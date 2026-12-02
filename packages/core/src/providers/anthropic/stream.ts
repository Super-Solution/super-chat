// Anthropic SSE dialect → normalized StreamEvents.
//
// Shape of the stream: message_start, then per content block a
// content_block_start / *_delta / *_stop trio (indexed), then message_delta
// (stop_reason + output usage) and message_stop. Deltas are typed:
// text_delta, thinking_delta, signature_delta (the thinking replay token,
// arriving at the END of a thinking block), input_json_delta (tool args).

import { parseSSEJson } from "../../transport/sse.js";
import { AgentError } from "../../errors.js";
import { repairToolArguments } from "../../tools/repair.js";
import { text } from "../shared.js";
import type { StreamEvent } from "../types.js";
import { finishFromAnthropic, usageFromAnthropic } from "./map-out.js";
import type { AnthropicStreamEvent, AnthropicUsage } from "./wire.js";

export async function* streamAnthropic(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  type PendingTool = { callId: string; name: string; args: string };
  const toolsByIndex = new Map<number, PendingTool>();
  let inputUsage: AnthropicUsage | undefined;
  let outputUsage: AnthropicUsage | undefined;
  let stopReason: Parameters<typeof finishFromAnthropic>[0] = null;

  for await (const frame of parseSSEJson<AnthropicStreamEvent>(body)) {
    const event = frame.data;
    // A compatible server may send a frame that is not an event at all (`data: null`, a bare number) or leave out
    // the part an event is about: skip it rather than end the turn with "Cannot read properties of undefined".
    if (event === null || typeof event !== "object") continue;
    switch (event.type) {
      case "message_start":
        inputUsage = event.message?.usage;
        yield { type: "start", responseId: text(event.message?.id), modelId: text(event.message?.model) ?? "" };
        break;

      case "content_block_start": {
        if (event.content_block?.type === "tool_use") {
          const callId = text(event.content_block.id);
          const name = text(event.content_block.name);
          if (!callId || !name) {
            yield { type: "error", error: { message: "The model sent a tool call without an id or a name.", code: "invalid_upstream_event" } };
            return;
          }
          const pending: PendingTool = {
            callId,
            name,
            // `input` on the start block is {} — args stream via input_json_delta.
            args: "",
          };
          toolsByIndex.set(event.index, pending);
          yield { type: "tool-call-start", callId: pending.callId, name: pending.name };
        }
        break;
      }

      case "content_block_delta": {
        const delta = event.delta;
        if (!delta) break;
        if (delta.type === "text_delta") {
          const t = text(delta.text);
          if (t) yield { type: "text-delta", delta: t };
        } else if (delta.type === "thinking_delta") {
          const t = text(delta.thinking);
          if (t) yield { type: "reasoning-delta", delta: t };
        } else if (delta.type === "signature_delta") {
          // The replay token arrives at the end of the thinking block. Emit an
          // empty reasoning delta carrying it — the collector stamps it onto
          // the accumulated reasoning part.
          const signature = text(delta.signature);
          if (signature) yield { type: "reasoning-delta", delta: "", signature };
        } else if (delta.type === "input_json_delta") {
          const pending = toolsByIndex.get(event.index);
          const partial = text(delta.partial_json);
          if (pending && partial) {
            pending.args += partial;
            yield { type: "tool-call-delta", callId: pending.callId, argsDelta: partial };
          }
        }
        break;
      }

      case "content_block_stop": {
        const pending = toolsByIndex.get(event.index);
        if (pending) {
          const { value, repaired } = repairToolArguments(pending.args || "{}");
          yield { type: "tool-call-end", callId: pending.callId, name: pending.name, input: value, repaired };
          toolsByIndex.delete(event.index);
        }
        break;
      }

      case "message_delta":
        if (event.delta?.stop_reason) stopReason = event.delta.stop_reason;
        if (event.usage) outputUsage = event.usage;
        break;

      case "message_stop": {
        // Input tokens arrive on message_start, output tokens on message_delta —
        // merge before reporting, or every streamed turn meters as zero input.
        const usage = usageFromAnthropic({ ...(inputUsage ?? {}), ...(outputUsage ?? {}) });
        yield { type: "usage", usage };
        yield { type: "finish", finishReason: finishFromAnthropic(stopReason), usage };
        return;
      }

      case "error":
        yield { type: "error", error: { message: text(event.error?.message) ?? "Stream error", code: text(event.error?.type) } };
        return;

      default:
        break; // ping and future event types
    }
  }

  // Stream ended without message_stop (dropped connection, proxy timeout). Finishing quietly would show the user a
  // truncated answer as a finished one, so report it; what already streamed stays in the transcript.
  throw new AgentError("network", "The model's stream ended before it finished.", { provider: "anthropic" });
}
