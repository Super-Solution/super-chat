// Normalized request → Gemini generateContent wire.
//
// Structural differences from the other two adapters that matter here:
//   • Roles are `user` / `model`; the system prompt is `systemInstruction`, not
//     a message. Tool RESULTS ride in a USER turn as `functionResponse` parts.
//   • A `functionResponse.response` must be an object, so a bare value is
//     wrapped as `{ output }` (or `{ error }` for a failed call).
//   • Call ids are optional on this wire. When Gemini sent none, map-out mints
//     a local id (LOCAL_ID_PREFIX) so the runtime can correlate the result —
//     and map-in never sends a minted id back, since the server never issued it.
//   • Thinking models stamp a `thoughtSignature` on function-call parts; it must
//     come back on the same part or the next request is rejected.
//   • Tool schemas go out as `parametersJsonSchema` (full JSON Schema), so no
//     conversion to the OpenAPI subset that `parameters` accepts.

import type { ContentPart, MediaSource, Message } from "../../content/types.js";
import { filterNativeTools, foreignFileText } from "../shared.js";
import type { NormalizedRequest, ToolSpec } from "../types.js";
import type {
  GeminiContent,
  GeminiGenerationConfig,
  GeminiPart,
  GeminiRequest,
  GeminiThinkingConfig,
  GeminiTool,
  GeminiToolConfig,
} from "./wire.js";

/** Prefix of call ids minted locally because Gemini sent none. Never sent back. */
export const LOCAL_ID_PREFIX = "gemini-local-";

export type GeminiBuildOptions = {
  providerId?: string;
};

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const tryParse = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
};

const wireId = (callId: string): { id?: string } => (callId.startsWith(LOCAL_ID_PREFIX) ? {} : { id: callId });

function mediaPart(
  kind: "image" | "file",
  source: MediaSource,
  mimeType: string | undefined,
  filename: string | undefined,
  providerId: string,
): GeminiPart {
  if (source.kind === "base64") return { inlineData: { mimeType: mimeType ?? "application/octet-stream", data: source.data } };
  if (source.kind === "url") return { fileData: { fileUri: source.url, ...(mimeType ? { mimeType } : {}) } };
  if (source.provider !== providerId) return { text: foreignFileText(kind, filename, source) };
  return { fileData: { fileUri: source.id, ...(mimeType ? { mimeType } : {}) } };
}

function toPart(part: ContentPart, providerId: string): GeminiPart | null {
  switch (part.type) {
    case "text":
      // A signed part goes back exactly as received, even with empty text.
      if (part.signature) return { text: part.text, thoughtSignature: part.signature };
      return part.text ? { text: part.text } : null;
    case "reasoning":
      // A thought summary is display-only unless it carries its signature.
      return part.signature && part.text ? { text: part.text, thought: true, thoughtSignature: part.signature } : null;
    case "image":
      return mediaPart("image", part.source, part.mediaType ?? (part.source.kind === "base64" ? "image/png" : undefined), undefined, providerId);
    case "file":
      return mediaPart("file", part.source, part.mediaType, part.filename, providerId);
    case "audio":
      return mediaPart("file", part.source, part.mediaType, undefined, providerId);
    case "tool-call": {
      const input = typeof part.input === "string" ? tryParse(part.input) : part.input;
      return {
        functionCall: { name: part.name, args: isPlainObject(input) ? input : {}, ...wireId(part.callId) },
        ...(part.signature ? { thoughtSignature: part.signature } : {}),
      };
    }
    case "tool-result": {
      const key = part.failure ? "error" : "output";
      const response = isPlainObject(part.output) && !part.failure ? part.output : { [key]: part.output ?? null };
      return { functionResponse: { name: part.name, response, ...wireId(part.callId) } };
    }
    default:
      return null; // artifact parts are UI-only
  }
}

/**
 * Drop a call with no result and a result with no call. A cancelled turn leaves
 * the first in persisted history, and either one makes the request invalid —
 * prune rather than let one lost step poison the thread.
 */
function pruneUnpaired(messages: readonly Message[]): Message[] {
  const calls = new Set<string>();
  const results = new Set<string>();
  for (const m of messages) {
    for (const p of m.parts) {
      if (p.type === "tool-call") calls.add(p.callId);
      else if (p.type === "tool-result") results.add(p.callId);
    }
  }
  return messages.map((m) => ({
    ...m,
    parts: m.parts.filter(
      (p) => (p.type !== "tool-call" || results.has(p.callId)) && (p.type !== "tool-result" || calls.has(p.callId)),
    ),
  }));
}

/**
 * Fold normalized messages into Gemini's user/model contents, merging adjacent
 * same-role turns. Role is decided per PART, not per message: a committed
 * assistant turn holds its calls, their results and the final answer in one
 * message, and the results must ride in a user turn between the calls and the
 * answer (calls first, then all results: "FC1, FC2, FR1, FR2").
 */
export function toGeminiContents(messages: readonly Message[], providerId = "gemini"): GeminiContent[] {
  const out: GeminiContent[] = [];
  for (const m of pruneUnpaired(messages)) {
    if (m.role === "system") continue;
    const messageRole: GeminiContent["role"] = m.role === "assistant" ? "model" : "user";
    for (const p of m.parts) {
      const part = toPart(p, providerId);
      if (!part) continue;
      const role = p.type === "tool-result" ? "user" : messageRole;
      const last = out[out.length - 1];
      if (last && last.role === role) last.parts.push(part);
      else out.push({ role, parts: [part] });
    }
  }
  return out;
}

function toDeclarations(tools: readonly ToolSpec[]) {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    parametersJsonSchema: t.parameters as Record<string, unknown>,
  }));
}

/**
 * Provider-hosted tools arrive as `{ type: "google_search", ...config }` (the
 * shared `ProviderNativeTool` shape) and go out as `{ google_search: config }`.
 */
function toNativeTools(value: unknown): GeminiTool[] {
  return filterNativeTools(value).map(({ type, ...config }) => ({ [type]: config }));
}

function toToolConfig(req: NormalizedRequest): GeminiToolConfig | undefined {
  if (req.activeTools?.length === 0) return { functionCallingConfig: { mode: "NONE" } };
  if (req.activeTools?.length === 1 && req.tools && req.tools.length > 1) {
    return { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [req.activeTools[0]!] } };
  }
  switch (req.toolChoice?.type) {
    case "none":
      return { functionCallingConfig: { mode: "NONE" } };
    case "required":
      return { functionCallingConfig: { mode: "ANY" } };
    case "tool":
      return { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [req.toolChoice.name] } };
    default:
      return undefined;
  }
}

/** Gemini 2.x takes a token budget (512 is flash-lite's floor); 3 and later take a level. */
const BUDGET: Record<string, number> = { minimal: 512, low: 1024, medium: 8192, high: 24576 };

/**
 * Models that refuse `thinkingLevel: "minimal"` (the Gemini 4 family,
 * 3.8 Flash and the Pro models); minimal becomes low there. `xhigh` (Gemini 4
 * Neon/Hydrogen) has no normalized effort; set it through providerOptions.
 */
const NO_MINIMAL = /^gemini-4-|^gemini-3\.8-flash|-pro\b/;

function thinkingConfig(req: NormalizedRequest): GeminiThinkingConfig | undefined {
  if (!req.reasoning) return undefined;
  const model = req.model.replace(/^models\//, "");
  const out: GeminiThinkingConfig = {};
  if (req.reasoning.summary && req.reasoning.summary !== "none") out.includeThoughts = true;
  const effort = req.reasoning.effort;
  if (effort) {
    if (/^gemini-(1|2)\./.test(model)) out.thinkingBudget = BUDGET[effort];
    else out.thinkingLevel = effort === "minimal" && NO_MINIMAL.test(model) ? "low" : effort;
  }
  return Object.keys(out).length ? out : undefined;
}

export function buildGeminiRequest(req: NormalizedRequest, opts: GeminiBuildOptions = {}): GeminiRequest {
  const providerId = opts.providerId ?? "gemini";

  const systemFromMessages = req.messages
    .filter((m) => m.role === "system")
    .flatMap((m) => m.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text))
    .join("\n\n");
  const system = [req.system, systemFromMessages].filter(Boolean).join("\n\n");

  const out: GeminiRequest = { contents: toGeminiContents(req.messages, providerId) };
  if (system) out.systemInstruction = { parts: [{ text: system }] };

  // Narrowing by activeTools declares only the active subset: this wire has no
  // allow-list for AUTO mode, and an undeclared tool cannot be called.
  const active = req.activeTools && req.activeTools.length > 1 ? new Set(req.activeTools) : undefined;
  const declared = (req.tools ?? []).filter((t) => !active || active.has(t.name));
  const native = toNativeTools(req.providerTools?.[providerId]);
  if (declared.length || native.length) {
    out.tools = [...(declared.length ? [{ functionDeclarations: toDeclarations(declared) }] : []), ...native];
    if (declared.length) {
      const config = toToolConfig(req);
      if (config) out.toolConfig = config;
    }
  }

  const gen: GeminiGenerationConfig = {};
  if (req.maxOutputTokens != null) gen.maxOutputTokens = req.maxOutputTokens;
  if (req.temperature != null) gen.temperature = req.temperature;
  if (req.topP != null) gen.topP = req.topP;
  if (req.stopSequences?.length) gen.stopSequences = req.stopSequences;
  if (req.responseFormat?.type === "json") gen.responseMimeType = "application/json";
  if (req.responseFormat?.type === "json_schema") {
    gen.responseMimeType = "application/json";
    gen.responseJsonSchema = req.responseFormat.schema as Record<string, unknown>;
  }
  const thinking = thinkingConfig(req);
  if (thinking) gen.thinkingConfig = thinking;

  // providerOptions merge on top; `generationConfig` merges one level deep so
  // passing e.g. `{ generationConfig: { seed: 1 } }` doesn't drop the rest.
  const { generationConfig: extraGen, ...extra } = (req.providerOptions?.[providerId] ?? {}) as Record<string, unknown>;
  const mergedGen = isPlainObject(extraGen) ? { ...gen, ...extraGen } : gen;
  if (Object.keys(mergedGen).length) out.generationConfig = mergedGen;
  Object.assign(out, extra);
  return out;
}
