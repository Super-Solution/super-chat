// The Gemini provider — the third adapter, on the Gemini API
// (generativelanguage.googleapis.com/v1beta), not Vertex AI.
//
// Two endpoints: POST /models/{model}:generateContent and
// POST /models/{model}:streamGenerateContent?alt=sse. No background mode, no
// server-side history; the Files API upload is not implemented, but a file
// already uploaded can be referenced as a providerFile whose id is its URI.
//
// Auth note: an API key rides in the `x-goog-api-key` header (Bearer is for
// OAuth tokens only). Use `authStyle: "x-goog-api-key"` on a direct transport
// or a proxy provider entry.

import { AgentError, toAgentError } from "../../errors.js";
import { errorFromResponse, withRetry } from "../../transport/retry.js";
import type { RetryPolicy, Transport } from "../../transport/types.js";
import { readObject, text, withDefaultTimeout } from "../shared.js";
import type {
  CallOptions,
  GenerateResult,
  ModelInfo,
  NormalizedRequest,
  Provider,
  ProviderCapabilities,
  StreamEvent,
} from "../types.js";
import { buildGeminiRequest } from "./map-in.js";
import { finishFromGemini, partsFromGemini, usageFromGemini } from "./map-out.js";
import { streamGemini } from "./stream.js";
import type { GeminiResponse } from "./wire.js";

export type GeminiProviderConfig = {
  transport: Transport;
  /** Provider id, so several instances can coexist. Defaults to "gemini". */
  id?: string;
  label?: string;
  retry?: RetryPolicy;
  capabilities?: Partial<ProviderCapabilities>;
  models?: ModelInfo[];
};

const GEMINI_CAPS: ProviderCapabilities = {
  streaming: true,
  backgroundJobs: false,
  resumableStreams: false,
  tools: true,
  parallelToolCalls: true,
  images: true,
  files: true,
  audio: true,
  reasoning: true,
  strictJsonSchema: false,
  serverSideHistory: false,
  fileUpload: false,
};

// As listed on the Gemini API models page, December 2026. A static list goes
// stale with every release: pass `models` to override it.
const GEMINI_MODELS: ModelInfo[] = [
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", contextWindow: 1_048_576, maxOutputTokens: 65_536 },
  { id: "gemini-4-neon", label: "Gemini 4 Neon", contextWindow: 1_048_576, maxOutputTokens: 65_536 },
  { id: "gemini-4-carbon", label: "Gemini 4 Carbon", contextWindow: 1_048_576, maxOutputTokens: 65_536 },
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
];

/** A model id is a path segment here: refuse anything that could change the path. */
function modelPath(model: string, provider: string): string {
  const id = model.replace(/^models\//, "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) {
    throw new AgentError("invalid-request", `"${model}" is not a valid Gemini model id.`, { provider });
  }
  return `/models/${id}`;
}

export function createGeminiProvider(config: GeminiProviderConfig): Provider {
  const id = config.id ?? "gemini";
  const capabilities: ProviderCapabilities = { ...GEMINI_CAPS, ...config.capabilities };

  async function call(req: NormalizedRequest, opts: CallOptions | undefined, stream: boolean): Promise<Response> {
    const signal = withDefaultTimeout(opts?.signal);
    const path = `${modelPath(req.model, id)}:${stream ? "streamGenerateContent" : "generateContent"}`;
    const body = buildGeminiRequest(req, { providerId: id });
    return withRetry(
      async () => {
        const res = await config.transport.fetch({
          provider: id,
          path,
          method: "POST",
          body,
          ...(stream ? { stream: true, query: { alt: "sse" } } : {}),
          ...(opts?.headers ? { headers: opts.headers } : {}),
          signal,
        });
        if (!res.ok) throw await errorFromResponse(res, id);
        return res;
      },
      { policy: config.retry, signal, provider: id },
    );
  }

  function guardRequest(req: NormalizedRequest) {
    if (req.background) {
      throw new AgentError("not-supported", `Provider "${id}" has no background mode. Use streaming or sync.`, { provider: id });
    }
    for (const m of req.messages) {
      for (const p of m.parts) {
        if (p.type === "image" && !capabilities.images) {
          throw new AgentError("not-supported", `Provider "${id}" does not accept image parts.`, { provider: id });
        }
        if (p.type === "audio" && !capabilities.audio && !p.transcript) {
          throw new AgentError("not-supported", `Provider "${id}" does not accept audio parts.`, { provider: id });
        }
      }
    }
  }

  /** No strict mode on this wire: drop the flag rather than send a field it rejects. */
  const prepare = (req: NormalizedRequest): NormalizedRequest => {
    guardRequest(req);
    let out = req;
    if (req.tools?.some((t) => t.strict)) out = { ...out, tools: req.tools.map(({ strict: _strict, ...t }) => t) };
    // Audio the provider cannot hear degrades to its transcript, as elsewhere.
    if (!capabilities.audio) {
      out = {
        ...out,
        messages: out.messages.map((m) => ({
          ...m,
          parts: m.parts.map((p) => (p.type === "audio" && p.transcript ? { type: "text" as const, text: p.transcript } : p)),
        })),
      };
    }
    return out;
  };

  return {
    id,
    label: config.label ?? "Gemini",
    capabilities,
    transport: config.transport,

    async generate(rawReq, opts): Promise<GenerateResult> {
      const req = prepare(rawReq);
      const res = await call(req, opts, false);
      const json = (await readObject(res, id)) as GeminiResponse;
      const parts = partsFromGemini(json, id);
      const candidate = Array.isArray(json.candidates) ? json.candidates[0] : undefined;
      return {
        parts,
        finishReason: finishFromGemini(
          candidate?.finishReason,
          parts.some((p) => p.type === "tool-call"),
          Boolean(text(json.promptFeedback?.blockReason)),
        ),
        usage: usageFromGemini(json.usageMetadata),
        ...(text(json.responseId) ? { responseId: text(json.responseId) } : {}),
        modelId: text(json.modelVersion) ?? req.model,
        raw: json,
      };
    },

    async *stream(rawReq, opts): AsyncIterable<StreamEvent> {
      try {
        const req = prepare(rawReq);
        const res = await call(req, opts, true);
        if (!res.body) throw new AgentError("network", "Response had no body to stream.", { provider: id });
        yield* streamGemini(res.body, id);
      } catch (e) {
        yield { type: "error", error: toAgentError(e, id) };
      }
    },

    async listModels(): Promise<ModelInfo[]> {
      return config.models ?? GEMINI_MODELS;
    },
  };
}
