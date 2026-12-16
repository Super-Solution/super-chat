// Embeddings seam.
//
// `Embedder` is one method: texts in, one vector per text out, same order. A host backs it with
// whatever it already pays for; `createOpenAICompatibleEmbedder()` covers every server that speaks
// OpenAI's `POST /v1/embeddings` (OpenAI, Azure's compatible endpoint, vLLM, Ollama, LM Studio, and
// Super Router through `createRouterEmbedder` in the router package). Plain `fetch`, no SDK, so it
// runs in a browser, a worker or Node alike, and a test passes its own `fetch`.

export type Embedder = {
  /** One vector per text, in the order given. Rejects on failure; callers fall back, never crash. */
  embed(texts: readonly string[], opts?: { signal?: AbortSignal; vars?: Record<string, unknown> }): Promise<number[][]>;
  /**
   * Names the vector space (model and dimensions), e.g. `"openai:text-embedding-3-small"`. Caches
   * and indexes key on it, so vectors from two models are never compared. Optional.
   */
  id?: string;
};

export type OpenAICompatibleEmbedderOptions = {
  /** Server origin or API root, e.g. `"https://api.openai.com"` or `"http://localhost:11434"`. `/v1/embeddings` is added unless `path` says otherwise. */
  baseUrl: string;
  /** Model id sent as `model`. */
  model: string;
  /** Sent as `Authorization: Bearer <apiKey>` when given. Keep it server-side. */
  apiKey?: string;
  /** Path appended to `baseUrl`. Default `/v1/embeddings`. */
  path?: string;
  /** Requested vector size, for models that can shorten theirs (`dimensions` in the request). */
  dimensions?: number;
  /** Most texts per request; a longer list is sent in several. Default 96. */
  batchSize?: number;
  /** Extra headers on every request. */
  headers?: Record<string, string>;
  /** Extra fields on every request body (e.g. `{ user: "..." }`, `{ encoding_format: "float" }`). */
  body?: Record<string, unknown>;
  fetch?: typeof fetch;
  /** Overrides the embedder's `id`. Default `openai-compatible:<model>[:<dimensions>]`. */
  id?: string;
};

/** The reason an embedding request failed, with the HTTP status when there was one. */
export class EmbeddingError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "EmbeddingError";
    this.status = status;
  }
}

/** Read an OpenAI-shaped embeddings reply: `{ data: [{ index, embedding }] }`, put back in input order. */
export function readEmbeddingResponse(body: unknown, expected: number): number[][] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new EmbeddingError("Embedding reply has no `data` list.");
  const out: (number[] | undefined)[] = Array.from({ length: expected }, () => undefined);
  data.forEach((item, position) => {
    const row = item as { index?: unknown; embedding?: unknown } | null;
    const index = typeof row?.index === "number" ? row.index : position;
    const vector = row?.embedding;
    if (!Array.isArray(vector) || !vector.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new EmbeddingError("Embedding reply has a row that is not a list of numbers (base64 encoding is not read; ask for floats).");
    }
    if (index >= 0 && index < expected) out[index] = vector as number[];
  });
  if (out.some((v) => !v)) throw new EmbeddingError(`Embedding reply has ${data.length} rows for ${expected} texts.`);
  return out as number[][];
}

export function createOpenAICompatibleEmbedder(opts: OpenAICompatibleEmbedderOptions): Embedder {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const url = base + (opts.path ?? (/\/v1$/.test(base) ? "/embeddings" : "/v1/embeddings"));
  const batchSize = Math.max(1, Math.floor(opts.batchSize ?? 96));
  const doFetch = opts.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));

  async function batch(texts: readonly string[], signal?: AbortSignal): Promise<number[][]> {
    let response: Response;
    try {
      response = await doFetch(url, {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
          ...opts.headers,
        },
        body: JSON.stringify({
          ...opts.body,
          model: opts.model,
          input: texts,
          ...(opts.dimensions ? { dimensions: opts.dimensions } : {}),
        }),
      });
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") throw error;
      throw new EmbeddingError(`Embedding request failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      let detail = "";
      try {
        const parsed = (await response.json()) as { error?: { message?: unknown; code?: unknown } | string };
        const err = parsed?.error;
        detail = typeof err === "string" ? err : typeof err?.message === "string" ? err.message : typeof err?.code === "string" ? err.code : "";
      } catch {
        /* not JSON */
      }
      throw new EmbeddingError(`Embedding request failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}.`, response.status);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new EmbeddingError("Embedding reply is not JSON.", response.status);
    }
    return readEmbeddingResponse(body, texts.length);
  }

  return {
    id: opts.id ?? `openai-compatible:${opts.model}${opts.dimensions ? `:${opts.dimensions}` : ""}`,
    async embed(texts, callOpts) {
      if (!texts.length) return [];
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += batchSize) out.push(...(await batch(texts.slice(i, i + batchSize), callOpts?.signal)));
      return out;
    },
  };
}

/** Cosine similarity in [-1, 1]; 0 when either vector is empty, all zeros, or the lengths differ. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export type EmbeddingCacheOptions = {
  /** Most texts kept; the least recently used goes first. Default 1000. */
  maxEntries?: number;
};

/**
 * Remember vectors by text, so a query asked twice or a fact that did not change is embedded once.
 * In process memory only; the cache is per embedder `id`, since it wraps one embedder.
 */
export function withEmbeddingCache(embedder: Embedder, opts: EmbeddingCacheOptions = {}): Embedder {
  const cap = Math.max(1, opts.maxEntries ?? 1000);
  const cache = new Map<string, number[]>();
  const touch = (text: string, vector: number[]) => {
    cache.delete(text);
    cache.set(text, vector);
    while (cache.size > cap) cache.delete(cache.keys().next().value as string);
  };
  return {
    ...(embedder.id ? { id: embedder.id } : {}),
    async embed(texts, callOpts) {
      const found = new Map<string, number[]>();
      for (const t of texts) {
        const hit = cache.get(t);
        if (hit) found.set(t, hit);
      }
      const missing = [...new Set(texts.filter((t) => !found.has(t)))];
      if (missing.length) {
        const vectors = await embedder.embed(missing, callOpts);
        if (vectors.length !== missing.length) throw new EmbeddingError(`Embedder returned ${vectors.length} vectors for ${missing.length} texts.`);
        missing.forEach((t, i) => found.set(t, vectors[i]!));
      }
      for (const [t, v] of found) touch(t, v);
      return texts.map((t) => found.get(t)!);
    },
  };
}
