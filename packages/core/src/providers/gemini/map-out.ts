// Gemini wire → normalized parts.

import { AgentError } from "../../errors.js";
import type { ContentPart, FinishReason, Usage } from "../../content/types.js";
import { count, text } from "../shared.js";
import { LOCAL_ID_PREFIX } from "./map-in.js";
import type { GeminiCandidate, GeminiFinishReason, GeminiPart, GeminiResponse, GeminiUsage } from "./wire.js";

/**
 * A call id for a `functionCall` Gemini sent without one. Unique across the
 * thread (not just the turn) because history pruning pairs calls and results
 * by id over the whole conversation.
 */
export function mintCallId(): string {
  return `${LOCAL_ID_PREFIX}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** One function-call part as a normalized tool call, or an error when it cannot be named. */
export function toolCallFromPart(part: GeminiPart, provider: string): Extract<ContentPart, { type: "tool-call" }> {
  const call = part.functionCall!;
  const name = text(call.name);
  if (!name) throw new AgentError("unknown", "The model sent a tool call without a name.", { provider });
  const signature = text(part.thoughtSignature);
  return {
    type: "tool-call",
    callId: text(call.id) ?? mintCallId(),
    name,
    input: isObject(call.args) ? call.args : {},
    status: "pending",
    ...(signature ? { signature } : {}),
  };
}

export function partsFromGemini(response: GeminiResponse, provider = "gemini"): ContentPart[] {
  const candidate: GeminiCandidate | undefined = Array.isArray(response?.candidates) ? response.candidates[0] : undefined;
  const parts: ContentPart[] = [];
  const wireParts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  for (const part of wireParts) {
    if (!isObject(part)) continue;
    if (part.functionCall) {
      parts.push(toolCallFromPart(part, provider));
    } else if (part.thought) {
      const signature = text(part.thoughtSignature);
      parts.push({ type: "reasoning", text: text(part.text) ?? "", ...(signature ? { signature } : {}) });
    } else if (typeof part.text === "string") {
      const signature = text(part.thoughtSignature);
      if (signature) parts.push({ type: "text", text: part.text, signature });
      else if (part.text) parts.push({ type: "text", text: part.text });
    } else if (part.executableCode || part.codeExecutionResult || part.inlineData) {
      // Provider-side work (code execution) or generated media: UI-only record,
      // stripped before the next request like the other adapters' hosted tools.
      const kind = part.executableCode ? "executableCode" : part.codeExecutionResult ? "codeExecutionResult" : "inlineData";
      parts.push({ type: "artifact", id: `${kind}_${parts.length}`, kind: `provider-tool:${kind}`, data: part });
    }
  }
  if (isObject(candidate?.groundingMetadata)) {
    parts.push({ type: "artifact", id: `grounding_${parts.length}`, kind: "provider-tool:grounding", data: candidate.groundingMetadata });
  }
  return parts;
}

export function finishFromGemini(reason: GeminiFinishReason | undefined, sawToolCall: boolean, blocked = false): FinishReason {
  if (blocked) return "content-filter";
  switch (reason) {
    case "STOP":
      return sawToolCall ? "tool-calls" : "stop";
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
    case "IMAGE_SAFETY":
      return "content-filter";
    case "MALFORMED_FUNCTION_CALL":
    case "UNEXPECTED_TOOL_CALL":
      return "error";
    default:
      return sawToolCall ? "tool-calls" : "unknown";
  }
}

export function usageFromGemini(usage: GeminiUsage | undefined): Usage {
  if (!isObject(usage)) return {};
  const input = count(usage.promptTokenCount) ?? 0;
  const answer = count(usage.candidatesTokenCount) ?? 0;
  const thoughts = count(usage.thoughtsTokenCount);
  const cached = count(usage.cachedContentTokenCount);
  // Thought tokens are billed as output; report them inside outputTokens and
  // again as reasoningTokens, as the OpenAI adapter does.
  const output = answer + (thoughts ?? 0);
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: count(usage.totalTokenCount) ?? input + output,
    ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
    ...(thoughts !== undefined ? { reasoningTokens: thoughts } : {}),
  };
}
