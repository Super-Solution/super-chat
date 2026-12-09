// Gemini SSE (`:streamGenerateContent?alt=sse`) → normalized StreamEvents.
//
// Unlike the other two dialects there are no typed delta events: every frame
// is a whole GenerateContentResponse holding the NEXT slice of parts. A
// function call arrives complete in one part (args already an object), so it
// becomes start → one delta → end at once. The last frame carries
// `finishReason`; usage is cumulative and the last value wins. There is no
// terminal event, so the stream simply ends — a finish reason is what proves
// the answer is complete.

import { AgentError } from "../../errors.js";
import { parseSSEJson } from "../../transport/sse.js";
import { text } from "../shared.js";
import type { StreamEvent } from "../types.js";
import { finishFromGemini, toolCallFromPart, usageFromGemini } from "./map-out.js";
import type { GeminiFinishReason, GeminiResponse, GeminiUsage } from "./wire.js";

export async function* streamGemini(body: ReadableStream<Uint8Array>, provider = "gemini"): AsyncGenerator<StreamEvent> {
  let started = false;
  let responseId: string | undefined;
  let usage: GeminiUsage | undefined;
  let finishReason: GeminiFinishReason | undefined;
  let blocked = false;
  let sawToolCall = false;

  for await (const frame of parseSSEJson<GeminiResponse>(body)) {
    const chunk = frame.data;
    if (chunk === null || typeof chunk !== "object") continue;

    if (chunk.error) {
      yield { type: "error", error: { message: text(chunk.error.message) ?? "Stream error", code: text(chunk.error.status) } };
      return;
    }

    if (!started) {
      started = true;
      responseId = text(chunk.responseId);
      yield { type: "start", responseId, modelId: text(chunk.modelVersion) ?? "" };
    }
    if (chunk.usageMetadata) usage = chunk.usageMetadata;
    if (text(chunk.promptFeedback?.blockReason)) blocked = true;

    const candidate = Array.isArray(chunk.candidates) ? chunk.candidates[0] : undefined;
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    for (const part of parts) {
      if (part === null || typeof part !== "object") continue;
      if (part.functionCall) {
        let call;
        try {
          call = toolCallFromPart(part, provider);
        } catch (e) {
          yield { type: "error", error: e };
          return;
        }
        sawToolCall = true;
        yield { type: "tool-call-start", callId: call.callId, name: call.name };
        yield { type: "tool-call-delta", callId: call.callId, argsDelta: JSON.stringify(call.input) };
        yield {
          type: "tool-call-end",
          callId: call.callId,
          name: call.name,
          input: call.input,
          ...(call.signature ? { signature: call.signature } : {}),
        };
      } else if (part.thought) {
        const delta = text(part.text) ?? "";
        const signature = text(part.thoughtSignature);
        if (delta || signature) yield { type: "reasoning-delta", delta, ...(signature ? { signature } : {}) };
      } else {
        const delta = text(part.text) ?? "";
        const signature = text(part.thoughtSignature);
        // A signature may arrive on an empty-text part at the end of a stream.
        if (signature) yield { type: "text-delta", delta, signature };
        else if (delta) yield { type: "text-delta", delta };
      }
    }
    if (candidate?.finishReason) finishReason = candidate.finishReason;
  }

  if (finishReason || blocked) {
    const normalized = usageFromGemini(usage);
    yield { type: "usage", usage: normalized };
    yield { type: "finish", finishReason: finishFromGemini(finishReason, sawToolCall, blocked), ...(responseId ? { responseId } : {}), usage: normalized };
    return;
  }

  // No finish reason: dropped connection or proxy timeout. Report it rather
  // than show a truncated answer as a finished one.
  throw new AgentError("network", "The model's stream ended before it finished.", { provider });
}
