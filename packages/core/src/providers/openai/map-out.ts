// OpenAI wire → normalized. The inverse of map-in, and the place where model
// output stops being provider-shaped.

import type { ContentPart, FinishReason, Usage } from "../../content/types.js";
import { repairToolArguments } from "../../tools/repair.js";
import { AgentError } from "../../errors.js";
import { count, text } from "../shared.js";
import type { ChatResponse, ChatUsage, ResponsesResponse, ResponsesUsage } from "./wire.js";

export function usageFromResponses(u?: ResponsesUsage): Usage {
  if (!u || typeof u !== "object") return {};
  const out: Usage = {};
  const set = (key: keyof Usage, value: unknown): void => {
    const n = count(value);
    if (n !== undefined) out[key] = n;
  };
  set("inputTokens", u.input_tokens);
  set("outputTokens", u.output_tokens);
  set("totalTokens", u.total_tokens);
  set("cachedInputTokens", u.input_tokens_details?.cached_tokens);
  set("reasoningTokens", u.output_tokens_details?.reasoning_tokens);
  return out;
}

export function usageFromChat(u?: ChatUsage): Usage {
  if (!u || typeof u !== "object") return {};
  const out: Usage = {};
  const set = (key: keyof Usage, value: unknown): void => {
    const n = count(value);
    if (n !== undefined) out[key] = n;
  };
  set("inputTokens", u.prompt_tokens);
  set("outputTokens", u.completion_tokens);
  set("totalTokens", u.total_tokens);
  set("cachedInputTokens", u.prompt_tokens_details?.cached_tokens);
  set("reasoningTokens", u.completion_tokens_details?.reasoning_tokens);
  return out;
}

/**
 * Map Responses `status` + `incomplete_details` to a finish reason.
 * `incomplete` is ambiguous on its own — the reason field is what distinguishes
 * "hit max_output_tokens" from "tripped a content filter", and those need
 * different handling upstream (retry bigger vs never retry).
 */
export function finishFromResponses(r: ResponsesResponse): FinishReason {
  switch (r.status) {
    case "completed":
      // A completed response whose only output is a tool call means the model is
      // mid-task, not done — the runtime must run tools and loop.
      return (Array.isArray(r.output) ? r.output : []).some((o) => typeof o === "object" && o !== null && o.type === "function_call")
        ? "tool-calls"
        : "stop";
    case "cancelled":
      return "cancelled";
    case "failed":
      return "error";
    case "incomplete": {
      const reason = text(r.incomplete_details?.reason) ?? "";
      if (/max_output_tokens|max_tokens|length/i.test(reason)) return "length";
      if (/content_filter|refusal|safety/i.test(reason)) return "content-filter";
      return "unknown";
    }
    default:
      return "unknown";
  }
}

export function finishFromChat(raw: string | null | undefined): FinishReason {
  switch (raw) {
    case "stop":
      return "stop";
    case "length":
      return "length";
    case "tool_calls":
    case "function_call":
      return "tool-calls";
    case "content_filter":
      return "content-filter";
    default:
      return raw ? "unknown" : "stop";
  }
}

export function partsFromResponses(r: ResponsesResponse): ContentPart[] {
  const parts: ContentPart[] = [];

  for (const item of Array.isArray(r?.output) ? r.output : []) {
    if (item === null || typeof item !== "object") continue;
    if (item.type === "message") {
      const content = (item as Extract<typeof item, { type: "message" }>).content;
      for (const c of Array.isArray(content) ? content : []) {
        if (c === null || typeof c !== "object") continue;
        const t = text((c as { text?: unknown }).text);
        const refusal = text((c as { refusal?: unknown }).refusal);
        if (c.type === "output_text" && t) parts.push({ type: "text", text: t });
        // A refusal is the model declining — surface it as text so the user sees
        // the reason instead of an empty bubble.
        else if (c.type === "refusal" && refusal) parts.push({ type: "text", text: refusal });
      }
      continue;
    }
    if (item.type === "function_call") {
      const call = item as Extract<typeof item, { type: "function_call" }>;
      const callId = text(call.call_id);
      const name = text(call.name);
      if (!callId || !name) throw new AgentError("unknown", "The model sent a tool call without an id or a name.", { provider: "openai" });
      const { value, repaired } = repairToolArguments(call.arguments);
      parts.push({
        type: "tool-call",
        callId,
        name,
        input: value,
        status: "pending",
        ...(repaired ? { repaired: true } : {}),
      });
      continue;
    }
    if (item.type === "reasoning") {
      const rz = item as Extract<typeof item, { type: "reasoning" }>;
      const summary = (Array.isArray(rz.summary) ? rz.summary : []).map((s) => text(s?.text) ?? "").join("\n");
      // `signature` carries the item id so the next turn can replay it — see the
      // reasoning branch in toResponsesInput.
      parts.push({ type: "reasoning", text: summary, signature: text(rz.id) ?? "" });
      continue;
    }
    // Anything else the model emitted is a PROVIDER-HOSTED tool record
    // (web_search_call, code_interpreter_call, …): work that happened
    // server-side with no call for us to execute. Surface it as an artifact so
    // the transcript shows the agent searched rather than the answer arriving
    // from nowhere — artifacts are UI-only and stripped before the next
    // request, so this costs nothing at request time.
    const record = item as { type: string; id?: string; status?: string };
    parts.push({
      type: "artifact",
      id: text(record.id) ?? `${record.type}_${parts.length}`,
      kind: `provider-tool:${record.type}`,
      data: record,
    });
  }

  return parts;
}

export function partsFromChat(r: ChatResponse): ContentPart[] {
  const choice = Array.isArray(r?.choices) ? r.choices[0] : undefined;
  if (!choice || typeof choice !== "object" || choice.message === null || typeof choice.message !== "object") return [];
  const parts: ContentPart[] = [];
  const msg = choice.message;

  const refusal = text(msg.refusal);
  if (refusal) parts.push({ type: "text", text: refusal });
  // Before the answer, matching both the order it was produced in and the
  // order streamChat emits it. Without this, a reasoning model showed its
  // thinking in stream mode and silently lost it in sync mode — same
  // provider, same model, different mode, different content.
  const reasoning = text(msg.reasoning_content);
  if (reasoning) parts.push({ type: "reasoning", text: reasoning });
  const content = text(msg.content);
  if (content) parts.push({ type: "text", text: content });

  for (const call of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
    if (call === null || typeof call !== "object") continue;
    const callId = text(call.id);
    const name = text(call.function?.name);
    if (!callId || !name) throw new AgentError("unknown", "The model sent a tool call without an id or a name.", { provider: "openai" });
    const { value, repaired } = repairToolArguments(call.function?.arguments);
    parts.push({
      type: "tool-call",
      callId,
      name,
      input: value,
      status: "pending",
      ...(repaired ? { repaired: true } : {}),
    });
  }

  return parts;
}
