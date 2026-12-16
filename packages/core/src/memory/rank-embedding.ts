// Memory ranked by meaning.
//
// `rankMemoryByQuery` orders facts by shared words; this orders them by embedding similarity to the
// query, so "what should I cook tonight" finds the fact "vegetarian, allergic to peanuts". Each fact
// is embedded once per version: vectors are cached by key and `updatedAt`, so an unchanged fact is
// never re-sent, and an edited one is. When the embedder fails the lexical order answers instead:
// a turn never loses its memory layer to an embeddings outage.

import { cosineSimilarity, type Embedder } from "../retrieval/embedding.js";
import type { ContextSourceInput } from "../context/types.js";
import { rankMemoryByQuery, type MemoryEntry } from "./memory.js";

type Fact = Pick<MemoryEntry, "key" | "value"> & { updatedAt?: number };

export type EmbeddingRankOptions = {
  /** Facts scoring below this are left out. Default: none are (the order changes, nothing is dropped). */
  minScore?: number;
  /** Fact vectors kept in memory. Default 2000. */
  cacheSize?: number;
  /** Used when the embedder fails. Default `rankMemoryByQuery`. */
  fallback?: <T extends Fact>(entries: readonly T[], query: string) => T[] | Promise<T[]>;
  /** Told when the embedder fails, before the fallback answers. */
  onError?: (error: unknown) => void;
};

/**
 * Usable as `rank` on both `createMemorySource` (called with the turn's input) and
 * `createRecallTool` (called with the `about` text).
 */
export type MemoryRanker = <T extends Fact>(entries: readonly T[], query: string | Pick<ContextSourceInput, "query" | "signal" | "vars">) => Promise<T[]>;

/** The text a fact is embedded as: its key read as words, then its value. */
export const memoryEmbeddingText = (e: Pick<MemoryEntry, "key" | "value">): string => `${e.key.replace(/[-_]+/g, " ")}: ${e.value}`;

export function rankMemoryByEmbedding(embedder: Embedder, opts: EmbeddingRankOptions = {}): MemoryRanker {
  const cap = Math.max(1, opts.cacheSize ?? 2000);
  const space = embedder.id ?? "";
  // `${space}\0${key}\0${updatedAt}` → the text it was made from and its vector.
  const cache = new Map<string, { text: string; vector: number[] }>();
  const queries = new Map<string, number[]>();
  const put = <V>(map: Map<string, V>, key: string, value: V, max: number) => {
    map.delete(key);
    map.set(key, value);
    while (map.size > max) map.delete(map.keys().next().value as string);
  };
  const fallback = opts.fallback ?? rankMemoryByQuery;

  return async (entries, about) => {
    const query = typeof about === "string" ? about : about.query;
    const signal = typeof about === "string" ? undefined : about.signal;
    const vars = typeof about === "string" ? undefined : about.vars;
    if (!query.trim() || !entries.length) return [...entries];

    const keyOf = (e: Fact) => `${space}\0${e.key}\0${e.updatedAt ?? ""}`;
    const texts = entries.map(memoryEmbeddingText);
    try {
      const missing: number[] = [];
      entries.forEach((e, i) => {
        const hit = cache.get(keyOf(e));
        // Same key and time but another text: a store that does not stamp updatedAt. Re-embed.
        if (!hit || hit.text !== texts[i]) missing.push(i);
      });
      let queryVector = queries.get(`${space}\0${query}`);
      const toEmbed = [...(queryVector ? [] : [query]), ...missing.map((i) => texts[i]!)];
      if (toEmbed.length) {
        const vectors = await embedder.embed(toEmbed, { signal, vars });
        if (vectors.length !== toEmbed.length) throw new Error(`Embedder returned ${vectors.length} vectors for ${toEmbed.length} texts.`);
        let next = 0;
        if (!queryVector) put(queries, `${space}\0${query}`, (queryVector = vectors[next++]!), 100);
        for (const i of missing) put(cache, keyOf(entries[i]!), { text: texts[i]!, vector: vectors[next++]! }, cap);
      }
      const min = opts.minScore ?? -Infinity;
      return entries
        .map((e, i) => ({ e, i, s: cosineSimilarity(queryVector!, cache.get(keyOf(e))?.vector ?? []) }))
        .filter((x) => x.s >= min)
        .sort((a, b) => b.s - a.s || a.i - b.i)
        .map((x) => x.e);
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") throw error;
      opts.onError?.(error);
      return fallback(entries, query);
    }
  };
}
