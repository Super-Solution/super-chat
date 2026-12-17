// SSE dialect → normalized StreamEvent. Two translators, because the two OpenAI
// streaming formats share nothing but the transport.
//
// Responses streams *semantic* events: `response.output_text.delta`,
// `response.function_call_arguments.delta`, each naming the item it belongs to.
// Chat Completions streams *positional* deltas: a `tool_calls` array whose
// entries are correlated by `index`, where the name arrives once on the first
// fragment and the arguments dribble in across the rest. The second format is
// the one that needs state, and getting that state wrong is why streamed
// parallel tool calls so often come out with merged arguments.

import { parseSSE, parseSSEJson } from "../../transport/sse.js";
import { AgentError, toAgentError } from "../../errors.js";
import { repairToolArguments } from "../../tools/repair.js";
import { text } from "../shared.js";
import type { StreamEvent } from "../types.js";
import { finishFromChat, finishFromResponses, usageFromChat, usageFromResponses } from "./map-out.js";
import type { ChatStreamChunk, ResponsesResponse, ResponsesStreamEvent } from "./wire.js";

/**
 * Translate a Responses SSE body. `onCursor` receives each event's
 * `sequence_number` so a caller can persist it and resume with `starting_after`
 * after a dropped connection.
 */
/** A frame the model's provider should never send (a tool call without an id or name): the turn ends with this, not with a call nobody can answer. */
const malformed = (message: string): StreamEvent => ({ type: "error", error: { message, code: "invalid_upstream_event" } });

export async function* streamResponses(
  body: ReadableStream<Uint8Array>,
  opts: { onCursor?: (seq: number) => void } = {},
): AsyncGenerator<StreamEvent> {
  // call_id is only present on the item, not on the argument deltas, so we key
  // pending calls by item_id and resolve the call_id when the item completes.
  const callsByItemId = new Map<string, { callId: string; name: string; args: string }>();
  let started = false;

  for await (const { data } of parseSSEJson<ResponsesStreamEvent>(body)) {
    if (data === null || typeof data !== "object") continue; // not an event (`data: null`, a bare number)
    if (typeof data.sequence_number === "number") opts.onCursor?.(data.sequence_number);

    switch (data.type) {
      case "response.created":
      case "response.in_progress": {
        if (started) break;
        started = true;
        yield { type: "start", responseId: text(data.response?.id), modelId: text(data.response?.model) ?? "" };
        break;
      }

      case "response.output_item.added": {
        const item = data.item;
        if (item?.type === "function_call") {
          const fc = item as { call_id?: unknown; name?: unknown; id?: unknown };
          const callId = text(fc.call_id);
          const name = text(fc.name);
          if (!callId || !name) {
            yield malformed("The model sent a tool call without an id or a name.");
            return;
          }
          callsByItemId.set(text(fc.id) || callId, { callId, name, args: "" });
          yield { type: "tool-call-start", callId, name };
        }
        break;
      }

      case "response.output_text.delta": {
        const delta = text(data.delta);
        if (delta) yield { type: "text-delta", delta };
        break;
      }

      case "response.reasoning_summary_text.delta": {
        const delta = text(data.delta);
        if (delta) {
          const signature = text(data.item_id);
          yield { type: "reasoning-delta", delta, ...(signature ? { signature } : {}) };
        }
        break;
      }

      case "response.function_call_arguments.delta": {
        const key = text(data.item_id) ?? "";
        const pending = callsByItemId.get(key);
        const delta = text(data.delta);
        if (pending && delta) {
          pending.args += delta;
          yield { type: "tool-call-delta", callId: pending.callId, argsDelta: delta };
        }
        break;
      }

      case "response.function_call_arguments.done": {
        const key = text(data.item_id) ?? "";
        const pending = callsByItemId.get(key);
        if (pending) {
          // Prefer the API's own complete `arguments` over our concatenation —
          // a dropped delta frame would otherwise yield truncated JSON.
          const raw = text(data.arguments) ?? pending.args;
          const { value, repaired } = repairToolArguments(raw);
          yield { type: "tool-call-end", callId: pending.callId, name: pending.name, input: value, repaired };
          callsByItemId.delete(key);
        }
        break;
      }

      case "response.completed":
      case "response.incomplete":
      case "response.failed": {
        const r = data.response;
        if (!r) break;
        // Any call that never got a `.done` event (stream cut short) still needs
        // to be emitted, or the runtime waits forever for a result it will
        // never be asked to produce.
        for (const [key, pending] of callsByItemId) {
          const { value, repaired } = repairToolArguments(pending.args);
          yield { type: "tool-call-end", callId: pending.callId, name: pending.name, input: value, repaired };
          callsByItemId.delete(key);
        }
        const usage = usageFromResponses(r.usage);
        yield { type: "usage", usage };
        yield { type: "finish", finishReason: finishFromResponses(r as ResponsesResponse), responseId: text(r.id), usage };
        return;
      }

      case "error": {
        yield { type: "error", error: { message: text(data.message) ?? "Stream error", code: text(data.code) } };
        return;
      }

      default:
        break; // content_part.added/done, output_item.done, … carry nothing new for us
    }
  }

  // No completed/failed/incomplete event: the connection closed early. Say so instead of ending as if it had finished.
  throw new AgentError("network", "The model's stream ended before it finished.", { provider: "openai" });
}

/**
 * The error a Chat Completions server sends in the middle of a reply: a frame `data: {"error": {...}}` with no
 * `choices`, after which it stops (no finish reason, no `[DONE]`). Super Router does this when its own stream to the
 * model fails, and OpenAI-compatible servers do it for a failure after the reply began.
 *
 * Read as nothing, that frame left the stream "ended before it finished" for every cause, and the real code and message
 * never reached the person or the retry policy. `error` may be an object (`{ message, code | type }`) or a bare string.
 * A code the kit knows (`rate_limit_exceeded`, `server_error`, `context_length_exceeded`...) keeps its kind; a code it
 * does not know is a stream that broke, so it is `network`: asked again, like the same stream cut short.
 */
function chatErrorFrame(data: unknown): AgentError | undefined {
  if (data === null || typeof data !== "object") return undefined;
  const frame = data as { error?: unknown; choices?: unknown };
  if (frame.error === undefined || frame.error === null || Array.isArray(frame.choices)) return undefined;
  const words = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const e = frame.error;
  const object = typeof e === "object" && !Array.isArray(e) ? (e as Record<string, unknown>) : undefined;
  const code = words(object?.code) ?? words(object?.type);
  const message = words(object ? object.message : e);
  const said = [code, message].filter((w, i, all) => w !== undefined && all.indexOf(w) === i).join(": ");
  const text = said ? `The model's stream reported an error: ${said}` : "The model's stream reported an error.";
  const known = toAgentError({ message: text, code: code ?? "" }, "openai");
  return new AgentError(known.kind === "unknown" ? "network" : known.kind, text, { provider: "openai", detail: e });
}

async function* chatChunks(
  body: ReadableStream<Uint8Array>,
  onDone: () => void,
): AsyncGenerator<{ event: string; data: ChatStreamChunk }> {
  for await (const msg of parseSSE(body)) {
    if (msg.data === "[DONE]") {
      onDone();
      return;
    }
    if (!msg.data) continue;
    try {
      yield { event: msg.event, data: JSON.parse(msg.data) as ChatStreamChunk };
    } catch {
      // a malformed frame is not worth killing a live stream over
    }
  }
}

/** Translate a Chat Completions SSE body. */
export async function* streamChat(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  // Correlate by the delta's `index`, NOT by array position in the chunk: a
  // chunk may carry only the entry that changed, so position is meaningless.
  const pending = new Map<number, { callId: string; name: string; args: string; announced: boolean }>();
  let started = false;
  let responseId: string | undefined;
  let finish: StreamEvent | null = null;
  let lastUsage: ReturnType<typeof usageFromChat> | null = null;

  // `[DONE]` is how a Chat Completions stream says it is over. A body that ends without it AND without a
  // finish_reason was cut off (a proxy timeout, a dropped connection); reporting that as "stop" would hand the
  // user half an answer as if it were whole.
  let sawDone = false;
  for await (const { data } of chatChunks(body, () => (sawDone = true))) {
    if (data === null || typeof data !== "object") continue; // not a chunk (`data: null`, a bare number)
    // An error frame after the reply finished changes nothing; before that it IS the end of the reply.
    const failure = chatErrorFrame(data);
    if (failure) {
      if (finish) continue;
      yield { type: "error", error: failure };
      return;
    }
    if (!started) {
      started = true;
      const id = text(data.id);
      responseId = id;
      yield { type: "start", responseId: id, modelId: text(data.model) ?? "" };
    }

    if (data.usage) lastUsage = usageFromChat(data.usage);

    const choice = Array.isArray(data.choices) ? data.choices[0] : undefined;
    if (!choice || typeof choice !== "object") continue;

    const delta = choice.delta !== null && typeof choice.delta === "object" && !Array.isArray(choice.delta) ? choice.delta : {};
    const reasoning = text(delta.reasoning_content);
    if (reasoning) yield { type: "reasoning-delta", delta: reasoning };
    const content = text(delta.content);
    if (content) yield { type: "text-delta", delta: content };

    for (const call of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      if (call === null || typeof call !== "object") continue;
      const index = typeof call.index === "number" && Number.isSafeInteger(call.index) ? call.index : 0;
      let entry = pending.get(index);
      if (!entry) {
        // `name` starts EMPTY and is only ever accumulated below. Seeding it
        // from this same fragment would then append it a second time, so a
        // server that sends the whole name up front — which is what the
        // OpenAI-compatible ones do — produced "visualizevisualize" and a
        // not-found on every streamed tool call.
        entry = { callId: text(call.id) || `call_${index}`, name: "", args: "", announced: false };
        pending.set(index, entry);
      }
      // id and name may each arrive on a later fragment than the first, and
      // the name may itself be split across fragments.
      const callId = text(call.id);
      if (callId) entry.callId = callId;
      const fn = call.function !== null && typeof call.function === "object" ? call.function : undefined;
      const fragmentName = text(fn?.name);
      if (fragmentName) entry.name += fragmentName;
      if (!entry.announced && entry.name && entry.callId) {
        entry.announced = true;
        yield { type: "tool-call-start", callId: entry.callId, name: entry.name };
      }
      const fragmentArgs = text(fn?.arguments);
      if (fragmentArgs) {
        entry.args += fragmentArgs;
        if (entry.announced) yield { type: "tool-call-delta", callId: entry.callId, argsDelta: fragmentArgs };
      }
    }

    const reason = text(choice.finish_reason);
    if (reason) {
      finish = { type: "finish", finishReason: finishFromChat(reason), ...(responseId !== undefined ? { responseId } : {}) };
    }
  }

  if (!finish && !sawDone) {
    throw new AgentError("network", "The model's stream ended before it finished.", { provider: "openai" });
  }

  // Tool calls complete at stream end here — Chat Completions has no per-call
  // "done" event, so we can only finalize once no more fragments can arrive.
  for (const entry of pending.values()) {
    if (!entry.name) {
      yield malformed("The model sent a tool call without a name.");
      return;
    }
    const { value, repaired } = repairToolArguments(entry.args);
    if (!entry.announced) yield { type: "tool-call-start", callId: entry.callId, name: entry.name };
    yield { type: "tool-call-end", callId: entry.callId, name: entry.name, input: value, repaired };
  }

  if (lastUsage) yield { type: "usage", usage: lastUsage };
  yield finish
    ? { ...(finish as Extract<StreamEvent, { type: "finish" }>), ...(lastUsage ? { usage: lastUsage } : {}) }
    : { type: "finish", finishReason: pending.size ? "tool-calls" : "stop", ...(lastUsage ? { usage: lastUsage } : {}) };
}

/**
 * Read a Responses SSE body purely to recover the terminal response object.
 * Used when resuming a background job's stream: the caller wants the final
 * result, not the deltas it already missed.
 */
export async function finalResponseFromStream(
  body: ReadableStream<Uint8Array>,
): Promise<ResponsesResponse | null> {
  for await (const msg of parseSSE(body)) {
    if (!msg.data || msg.data === "[DONE]") continue;
    try {
      const evt = JSON.parse(msg.data) as ResponsesStreamEvent;
      if (
        (evt.type === "response.completed" || evt.type === "response.failed" || evt.type === "response.incomplete") &&
        evt.response
      ) {
        return evt.response;
      }
    } catch {
      continue;
    }
  }
  return null;
}
