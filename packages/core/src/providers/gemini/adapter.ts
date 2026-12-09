// The Gemini provider — the third adapter, on the Gemini API
// (generativelanguage.googleapis.com/v1beta), not Vertex AI.
//
// Endpoints: POST /models/{model}:generateContent,
// POST /models/{model}:streamGenerateContent?alt=sse, and GET /models for
// listModels (a proxy must allow it). No background mode, no
// server-side history; the Files API upload is not implemented, but a file
// already uploaded can be referenced as a providerFile whose id is its URI.
//
// Auth note: an API key rides in the `x-goog-api-key` header (Bearer is for
// OAuth tokens only). Use `authStyle: "x-goog-api-key"` on a direct transport
// or a proxy provider entry.

import { AgentError, toAgentError } from "../../errors.js";
import { errorFromResponse, withRetry } from "../../transport/retry.js";
import type { RetryPolicy, Transport } from "../../transport/types.js";
import { count, readObject, text, withDefaultTimeout } from "../shared.js";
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

/** Most pages `listModels` follows. The API caps a page at 1000 models, so this is a loop guard; reaching it throws rather than returning a truncated list. */
const MAX_MODEL_PAGES = 20;

/**
 * One `Model` resource from `GET /models` as a ModelInfo, or undefined when it
 * has no usable name. Everything comes from the API's own fields: no model
 * knowledge lives here.
 */
function modelInfoFrom(raw: unknown): ModelInfo | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const m = raw as Record<string, unknown>;
  const name = text(m.name);
  if (!name) return undefined;
  const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : undefined;
  // A model that cannot generateContent (an embedding model) cannot be a chat model.
  if (methods && !methods.includes("generateContent")) return undefined;
  const label = text(m.displayName);
  const contextWindow = count(m.inputTokenLimit);
  const maxOutputTokens = count(m.outputTokenLimit);
  return {
    id: name.replace(/^models\//, ""),
    ...(label ? { label } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(typeof m.thinking === "boolean" ? { supports: { reasoning: m.thinking } } : {}),
  };
}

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

    /**
     * The live list from `GET /models`, every page. No built-in fallback: a
     * failed call (an allowlist without `GET /models`, a bad key) is thrown, so
     * a picker never shows a list that was true on some past date.
     * `config.models` is the host's own override, used as given.
     */
    async listModels(opts): Promise<ModelInfo[]> {
      if (config.models) return config.models;
      const out: ModelInfo[] = [];
      let pageToken: string | undefined;
      for (let page = 0; ; page++) {
        if (page >= MAX_MODEL_PAGES) {
          throw new AgentError("unknown", `Gemini model list did not end after ${MAX_MODEL_PAGES} pages; refusing to return a truncated list.`, { provider: id });
        }
        // Each page gets its own deadline, so a long list is not cut short by the first pages' time.
        const signal = withDefaultTimeout(opts?.signal);
        const res = await withRetry(
          async () => {
            const r = await config.transport.fetch({
              provider: id,
              path: "/models",
              method: "GET",
              query: { pageSize: 1000, ...(pageToken ? { pageToken } : {}) },
              ...(opts?.headers ? { headers: opts.headers } : {}),
              signal,
            });
            if (!r.ok) throw await errorFromResponse(r, id);
            return r;
          },
          { policy: config.retry, signal, provider: id },
        );
        const json = await readObject(res, id);
        for (const raw of Array.isArray(json.models) ? json.models : []) {
          const info = modelInfoFrom(raw);
          if (info) out.push(info);
        }
        const next = text(json.nextPageToken);
        if (!next || next === pageToken) break;
        pageToken = next;
      }
      return out;
    },
  };
}
