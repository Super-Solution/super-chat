// Vector retrieval.
//
// `VectorIndex` is the storage seam: upsert, query by vector, remove, each within a `namespace` so
// one index serves every user without one person's rows answering another's query.
// `createMemoryVectorIndex()` is the reference: an exact cosine scan in process memory, fine for a
// few thousand rows (a person's facts and past chats), not for a corpus. `createPgVectorIndex()`
// (pgvector.ts) is the same interface over Postgres. `createVectorRetriever()` puts an `Embedder`
// in front of an index and answers the `Retriever` seam, so it plugs into `createRetrievalSource()`
// exactly where `createKeywordRetriever()` does.

import { cosineSimilarity, type Embedder } from "./embedding.js";
import type { RetrievalDoc, RetrievedChunk, Retriever } from "./retrieval.js";

export type VectorRecord = {
  id: string;
  vector: number[];
  /** What a hit shows: the passage, the summary, the fact. */
  text: string;
  /** Anything the reader needs back (title, source, thread id, timestamps). Kept as JSON. */
  metadata?: Record<string, unknown>;
};

export type VectorMatch = Omit<VectorRecord, "vector"> & { score: number };

export type VectorIndexCallOptions = {
  /** Partition, usually one per user. Default `"default"`. */
  namespace?: string;
  signal?: AbortSignal;
};

export type VectorIndex = {
  upsert(records: readonly VectorRecord[], opts?: VectorIndexCallOptions): Promise<void>;
  /** Nearest first by cosine similarity. */
  query(vector: readonly number[], opts?: VectorIndexCallOptions & { limit?: number; minScore?: number }): Promise<VectorMatch[]>;
  remove(ids: readonly string[], opts?: VectorIndexCallOptions): Promise<void>;
  /** Optional: read records back by id (no vectors), so a writer can tell what is already indexed. */
  get?(ids: readonly string[], opts?: VectorIndexCallOptions): Promise<Omit<VectorRecord, "vector">[]>;
  /** Optional: drop a whole namespace (a person deleting their history). */
  clear?(opts?: VectorIndexCallOptions): Promise<void>;
};

export const DEFAULT_VECTOR_NAMESPACE = "default";
const ns = (opts?: VectorIndexCallOptions) => opts?.namespace || DEFAULT_VECTOR_NAMESPACE;

/** Exact cosine search in process memory. Records are copied in and out. */
export function createMemoryVectorIndex(): VectorIndex {
  const spaces = new Map<string, Map<string, VectorRecord>>();
  const space = (name: string) => {
    let s = spaces.get(name);
    if (!s) spaces.set(name, (s = new Map()));
    return s;
  };
  const strip = ({ vector: _vector, ...rest }: VectorRecord) => ({ ...rest, ...(rest.metadata ? { metadata: { ...rest.metadata } } : {}) });
  return {
    async upsert(records, opts) {
      const s = space(ns(opts));
      for (const r of records) {
        if (!r || typeof r.id !== "string" || !Array.isArray(r.vector)) continue;
        s.set(r.id, { id: r.id, vector: [...r.vector], text: String(r.text ?? ""), ...(r.metadata ? { metadata: { ...r.metadata } } : {}) });
      }
    },
    async query(vector, opts = {}) {
      const s = spaces.get(ns(opts));
      if (!s) return [];
      const limit = Math.max(1, Math.floor(opts.limit ?? 5));
      const min = opts.minScore ?? -Infinity;
      return [...s.values()]
        .map((r) => ({ r, score: cosineSimilarity(vector, r.vector) }))
        .filter((x) => x.score >= min)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(({ r, score }) => ({ ...strip(r), score }));
    },
    async remove(ids, opts) {
      const s = spaces.get(ns(opts));
      for (const id of ids) s?.delete(id);
    },
    async get(ids, opts) {
      const s = spaces.get(ns(opts));
      return ids.flatMap((id) => {
        const r = s?.get(id);
        return r ? [strip(r)] : [];
      });
    },
    async clear(opts) {
      spaces.delete(ns(opts));
    },
  };
}

export type VectorRetrieverOptions = {
  embedder: Embedder;
  /** Default: a new `createMemoryVectorIndex()`. */
  index?: VectorIndex;
  /**
   * Which namespace a call reads and writes, from the run's `vars` (`vars => vars.userId`). Return
   * nothing and a read finds nothing and a write throws, so rows never land in a scope nobody
   * named. Without this option everything shares one namespace.
   */
  scope?: (vars: Record<string, unknown>) => string | undefined | null;
  /** Hits scoring below this are left out. Default 0. */
  minScore?: number;
  /**
   * How a document is cut before embedding. Default: paragraphs (blank-line separated), as `createKeywordRetriever`
   * does. Return pieces with a `locator` (`chunk: chunkText`) and each hit says where it was.
   */
  chunk?: (text: string) => ReadonlyArray<string | { text: string; locator?: string }>;
  /**
   * Answers instead when the embedder fails (a network error, a quota), e.g. a
   * `createKeywordRetriever` over the same documents. Without it the failure is thrown and the
   * context builder records the source as failed, which costs that turn its evidence, not the turn.
   */
  fallback?: Retriever;
  /** Told when the embedder fails, before the fallback answers. */
  onError?: (error: unknown) => void;
};

export type VectorRetriever = Retriever & {
  /** Embed and index documents (chunked). Returns the chunk ids written. Re-adding a doc id replaces its chunks. */
  add(docs: readonly RetrievalDoc[], opts?: { vars?: Record<string, unknown>; signal?: AbortSignal }): Promise<string[]>;
  /** Remove documents by doc id (every chunk this retriever wrote for them) or by chunk id. */
  remove(ids: readonly string[], opts?: { vars?: Record<string, unknown> }): Promise<void>;
  readonly index: VectorIndex;
};

const NO_SCOPE = "No retrieval scope: the `scope` function returned nothing for these vars.";
const paragraphs = (text: string) =>
  text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

/** Embedding search behind the `Retriever` seam. */
export function createVectorRetriever(opts: VectorRetrieverOptions): VectorRetriever {
  const index = opts.index ?? createMemoryVectorIndex();
  const chunk = opts.chunk ?? paragraphs;
  // doc id → chunk ids written, per namespace, so re-adding or removing a doc reaches all its chunks.
  const chunksOf = new Map<string, Map<string, string[]>>();
  const namespaceOf = (vars: Record<string, unknown> | undefined): string | undefined => {
    if (!opts.scope) return DEFAULT_VECTOR_NAMESPACE;
    const id = opts.scope(vars ?? {});
    return typeof id === "string" && id ? id : undefined;
  };
  const docsIn = (namespace: string) => {
    let m = chunksOf.get(namespace);
    if (!m) chunksOf.set(namespace, (m = new Map()));
    return m;
  };

  return {
    index,
    async add(docs, callOpts = {}) {
      const namespace = namespaceOf(callOpts.vars);
      if (!namespace) throw new Error(NO_SCOPE);
      const known = docsIn(namespace);
      const records: Omit<VectorRecord, "vector">[] = [];
      const stale: string[] = [];
      for (const doc of docs) {
        if (!doc || typeof doc.id !== "string" || typeof doc.text !== "string") continue;
        stale.push(...(known.get(doc.id) ?? []));
        const ids: string[] = [];
        chunk(doc.text).forEach((piece, i) => {
          const { text, locator = doc.locator } = typeof piece === "string" ? { text: piece } : piece;
          const id = `${doc.id}#${i}`;
          ids.push(id);
          records.push({
            id,
            text,
            metadata: { docId: doc.id, ...(doc.title ? { title: doc.title } : {}), ...(doc.source ? { source: doc.source } : {}), ...(doc.uri ? { uri: doc.uri } : {}), ...(locator ? { locator } : {}) },
          });
        });
        known.set(doc.id, ids);
      }
      const fresh = new Set(records.map((r) => r.id));
      const gone = stale.filter((id) => !fresh.has(id));
      if (gone.length) await index.remove(gone, { namespace });
      if (!records.length) return [];
      const vectors = await opts.embedder.embed(
        records.map((r) => r.text),
        { signal: callOpts.signal, vars: callOpts.vars },
      );
      await index.upsert(
        records.map((r, i) => ({ ...r, vector: vectors[i]! })),
        { namespace, signal: callOpts.signal },
      );
      return records.map((r) => r.id);
    },
    async remove(ids, callOpts = {}) {
      const namespace = namespaceOf(callOpts.vars);
      if (!namespace) throw new Error(NO_SCOPE);
      const known = docsIn(namespace);
      const all = ids.flatMap((id) => {
        const chunks = known.get(id);
        known.delete(id);
        return chunks ?? [id];
      });
      if (all.length) await index.remove(all, { namespace });
    },
    async retrieve(query, callOpts = {}) {
      const namespace = namespaceOf(callOpts.vars);
      if (!namespace || !query.trim()) return [];
      let vector: number[] | undefined;
      try {
        [vector] = await opts.embedder.embed([query], { signal: callOpts.signal, vars: callOpts.vars });
      } catch (error) {
        if ((error as { name?: string })?.name === "AbortError" || !opts.fallback) throw error;
        opts.onError?.(error);
        return opts.fallback.retrieve(query, callOpts);
      }
      if (!vector) return [];
      const matches = await index.query(vector, { namespace, limit: callOpts.limit ?? 5, minScore: opts.minScore ?? 0, signal: callOpts.signal });
      return matches.map((m): RetrievedChunk => {
        const meta = m.metadata ?? {};
        const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
        return {
          id: m.id,
          text: m.text,
          score: m.score,
          ...(str(meta.title) ? { title: str(meta.title)! } : {}),
          ...(str(meta.source) ? { source: str(meta.source)! } : {}),
          ...(str(meta.uri) ? { uri: str(meta.uri)! } : {}),
          ...(str(meta.locator) ? { locator: str(meta.locator)! } : {}),
        };
      });
    },
  };
}
