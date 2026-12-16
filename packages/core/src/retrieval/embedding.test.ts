import { describe, expect, it } from "vitest";
import { ContextBuilder } from "../context/builder.js";
import { userMessage } from "../content/parts.js";
import { cosineSimilarity, createOpenAICompatibleEmbedder, EmbeddingError, readEmbeddingResponse, withEmbeddingCache } from "./embedding.js";
import { fakeEmbedder } from "./embedding.fixtures.js";
import { createPgVectorIndex, pgVectorSchema, toPgVector } from "./pgvector.js";
import { createKeywordRetriever, createRetrievalSource } from "./retrieval.js";
import { createMemoryVectorIndex, createVectorRetriever } from "./vector.js";

type Seen = { url: string; init: RequestInit; body: { model: string; input: string[]; dimensions?: number; user?: string } };

/** A recorded OpenAI `/v1/embeddings` reply shape, rows deliberately out of order. */
function openAIReply(input: string[]) {
  return {
    object: "list",
    model: "text-embedding-3-small",
    data: input.map((t, index) => ({ object: "embedding", index, embedding: [t.length, index + 1, 0.5] })).reverse(),
    usage: { prompt_tokens: 8, total_tokens: 8 },
  };
}

function recordingFetch(reply: (body: Seen["body"]) => Response = (b) => Response.json(openAIReply(b.input))) {
  const seen: Seen[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    seen.push({ url, init, body });
    return reply(body);
  }) as unknown as typeof globalThis.fetch;
  return { seen, fetch };
}

describe("createOpenAICompatibleEmbedder", () => {
  it("posts model and input to /v1/embeddings with the key, and returns vectors in input order", async () => {
    const { seen, fetch } = recordingFetch();
    const embedder = createOpenAICompatibleEmbedder({ baseUrl: "https://api.example.com/", apiKey: "sk-test", model: "text-embedding-3-small", dimensions: 3, body: { user: "u1" }, fetch });
    const vectors = await embedder.embed(["a", "bbb"]);
    expect(vectors).toEqual([
      [1, 1, 0.5],
      [3, 2, 0.5],
    ]);
    expect(seen[0]!.url).toBe("https://api.example.com/v1/embeddings");
    expect((seen[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer sk-test");
    expect(seen[0]!.body).toEqual({ user: "u1", model: "text-embedding-3-small", input: ["a", "bbb"], dimensions: 3 });
    expect(embedder.id).toBe("openai-compatible:text-embedding-3-small:3");
  });

  it("accepts a base URL that already ends in /v1, and batches long lists", async () => {
    const { seen, fetch } = recordingFetch();
    const embedder = createOpenAICompatibleEmbedder({ baseUrl: "http://localhost:11434/v1", model: "nomic-embed-text", batchSize: 2, fetch });
    const vectors = await embedder.embed(["a", "b", "c", "d", "e"]);
    expect(vectors).toHaveLength(5);
    expect(seen.map((s) => s.body.input)).toEqual([["a", "b"], ["c", "d"], ["e"]]);
    expect(seen[0]!.url).toBe("http://localhost:11434/v1/embeddings");
    expect((seen[0]!.init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(await embedder.embed([])).toEqual([]);
    expect(seen).toHaveLength(3);
  });

  it("turns HTTP errors, network errors and malformed replies into EmbeddingError", async () => {
    const http = createOpenAICompatibleEmbedder({
      baseUrl: "https://x",
      model: "m",
      fetch: recordingFetch(() => Response.json({ error: { message: "quota exceeded" } }, { status: 429 })).fetch,
    });
    await expect(http.embed(["a"])).rejects.toMatchObject({ name: "EmbeddingError", status: 429, message: expect.stringContaining("quota exceeded") });

    const network = createOpenAICompatibleEmbedder({ baseUrl: "https://x", model: "m", fetch: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch });
    await expect(network.embed(["a"])).rejects.toBeInstanceOf(EmbeddingError);

    const short = createOpenAICompatibleEmbedder({ baseUrl: "https://x", model: "m", fetch: recordingFetch(() => Response.json({ data: [{ index: 0, embedding: [1] }] })).fetch });
    await expect(short.embed(["a", "b"])).rejects.toThrow(/1 rows for 2 texts/);

    expect(() => readEmbeddingResponse({ data: [{ embedding: "AAAA" }] }, 1)).toThrow(/base64/);
    expect(() => readEmbeddingResponse(null, 1)).toThrow(EmbeddingError);
  });
});

describe("withEmbeddingCache", () => {
  it("embeds each distinct text once and keeps order", async () => {
    const inner = fakeEmbedder();
    const cached = withEmbeddingCache(inner, { maxEntries: 2 });
    const first = await cached.embed(["cook dinner", "flight", "cook dinner"]);
    expect(inner.calls).toEqual([["cook dinner", "flight"]]);
    expect(first[0]).toEqual(first[2]);
    await cached.embed(["flight"]);
    expect(inner.calls).toHaveLength(1);
    // A batch larger than the cache still answers every text.
    expect(await cached.embed(["a", "b", "c"])).toHaveLength(3);
    expect(cached.id).toBe(inner.id);
  });
});

describe("cosineSimilarity", () => {
  it("is 1 for the same direction, 0 for orthogonal, mismatched or zero vectors", () => {
    expect(cosineSimilarity([1, 2], [2, 4])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([1, 0], [1, 0, 0])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});

const DOCS = [
  { id: "menu", title: "Menu notes", source: "kb", text: "Every dinner recipe here is vegetarian.\n\nNo peanuts in the kitchen." },
  { id: "ops", title: "Ops", source: "kb", text: "Deploy the typescript service with one command." },
];

describe("createVectorRetriever", () => {
  it("finds passages by meaning, not shared words, and plugs into createRetrievalSource", async () => {
    const retriever = createVectorRetriever({ embedder: fakeEmbedder() });
    expect(await retriever.add(DOCS)).toEqual(["menu#0", "menu#1", "ops#0"]);
    const hits = await retriever.retrieve("what should I cook tonight", { limit: 2 });
    expect(hits.map((h) => h.id)).toEqual(expect.arrayContaining(["menu#0", "menu#1"]));
    expect(hits[0]).toMatchObject({ title: "Menu notes", source: "kb" });
    expect(hits.every((h) => typeof h.score === "number")).toBe(true);

    const builder = new ContextBuilder({ identity: "T.", contextWindow: 32_000, sources: [createRetrievalSource(retriever, { limit: 1 })] });
    const built = await builder.build({ messages: [userMessage("anything quick to cook for lunch?")], vars: {} });
    expect(built.system).toContain("[1] Menu notes (kb)");
  });

  it("keeps each scope's rows apart and refuses writes with no scope", async () => {
    const retriever = createVectorRetriever({ embedder: fakeEmbedder(), scope: (v) => v.userId as string | undefined });
    await retriever.add([DOCS[0]!], { vars: { userId: "ann" } });
    await retriever.add([DOCS[1]!], { vars: { userId: "bob" } });
    expect((await retriever.retrieve("vegetarian dinner", { vars: { userId: "bob" } })).map((h) => h.id)).toEqual(["ops#0"]);
    expect((await retriever.retrieve("vegetarian dinner", { vars: { userId: "ann" } }))[0]!.id).toBe("menu#0");
    expect(await retriever.retrieve("vegetarian dinner", { vars: {} })).toEqual([]);
    await expect(retriever.add(DOCS, { vars: {} })).rejects.toThrow(/No retrieval scope/);
  });

  it("re-adding a document replaces its chunks; removing by doc id removes them all", async () => {
    const index = createMemoryVectorIndex();
    const retriever = createVectorRetriever({ embedder: fakeEmbedder(), index });
    await retriever.add([DOCS[0]!]);
    await retriever.add([{ id: "menu", text: "One vegetarian dinner." }]);
    expect((await index.get!(["menu#0", "menu#1"])).map((r) => r.id)).toEqual(["menu#0"]);
    await retriever.remove(["menu"]);
    expect(await index.get!(["menu#0"])).toEqual([]);
  });

  it("falls back to another retriever when the embedder fails, and throws without one", async () => {
    const embedder = fakeEmbedder();
    const errors: unknown[] = [];
    const retriever = createVectorRetriever({ embedder, fallback: createKeywordRetriever(DOCS), onError: (e) => errors.push(e) });
    await retriever.add(DOCS);
    embedder.fail = true;
    const hits = await retriever.retrieve("peanuts in the kitchen");
    expect(hits[0]!.id).toBe("menu#1");
    expect(errors).toHaveLength(1);
    await expect(createVectorRetriever({ embedder }).retrieve("peanuts")).rejects.toThrow("embeddings down");
  });

  it("respects minScore", async () => {
    const retriever = createVectorRetriever({ embedder: fakeEmbedder(), minScore: 0.9 });
    await retriever.add(DOCS);
    expect((await retriever.retrieve("deploy typescript code")).map((h) => h.id)).toEqual(["ops#0"]);
  });
});

describe("createMemoryVectorIndex", () => {
  it("queries nearest first within a namespace, and clears one namespace", async () => {
    const index = createMemoryVectorIndex();
    await index.upsert([{ id: "a", vector: [1, 0], text: "A", metadata: { t: 1 } }, { id: "b", vector: [0.7, 0.7], text: "B" }], { namespace: "u1" });
    await index.upsert([{ id: "c", vector: [1, 0], text: "C" }], { namespace: "u2" });
    expect((await index.query([1, 0], { namespace: "u1" })).map((m) => m.id)).toEqual(["a", "b"]);
    expect((await index.query([1, 0], { namespace: "u1", limit: 1 }))[0]).toEqual({ id: "a", text: "A", metadata: { t: 1 }, score: 1 });
    await index.clear!({ namespace: "u1" });
    expect(await index.query([1, 0], { namespace: "u1" })).toEqual([]);
    expect(await index.query([1, 0], { namespace: "u2" })).toHaveLength(1);
  });
});

describe("pgvector adapter", () => {
  function recorder(rows: Record<string, unknown>[] = []) {
    const calls: { sql: string; params: unknown[] }[] = [];
    return { calls, query: async (sql: string, params: unknown[]) => (calls.push({ sql, params }), { rows }) };
  }

  it("writes the schema for the given size and refuses table names that are not identifiers", () => {
    const ddl = pgVectorSchema({ dimensions: 1536, table: "app.memory_vectors" });
    expect(ddl).toContain("CREATE EXTENSION IF NOT EXISTS vector;");
    expect(ddl).toContain("embedding vector(1536) NOT NULL");
    expect(ddl).toContain("PRIMARY KEY (namespace, id)");
    expect(ddl).toContain("CREATE INDEX IF NOT EXISTS app_memory_vectors_embedding_idx ON app.memory_vectors USING hnsw (embedding vector_cosine_ops);");
    expect(pgVectorSchema({ dimensions: 3, ann: "none" })).not.toContain("CREATE INDEX");
    expect(() => pgVectorSchema({ dimensions: 3, table: "x; DROP TABLE users" })).toThrow(/plain table name/);
    expect(() => pgVectorSchema({ dimensions: 0 })).toThrow();
  });

  it("upserts with parameters only, scoped by namespace", async () => {
    const db = recorder();
    const index = createPgVectorIndex({ query: db.query });
    await index.upsert(
      [
        { id: "a", vector: [1, 2], text: "A", metadata: { title: "t" } },
        { id: "b", vector: [3, 4], text: "B" },
      ],
      { namespace: "user-1" },
    );
    const { sql, params } = db.calls[0]!;
    expect(sql).toContain("INSERT INTO superchat_vectors");
    expect(sql).toContain("($1, $2, $3, $4::jsonb, $5::vector, now()), ($1, $6, $7, $8::jsonb, $9::vector, now())");
    expect(sql).toContain("ON CONFLICT (namespace, id) DO UPDATE");
    expect(params).toEqual(["user-1", "a", "A", '{"title":"t"}', "[1,2]", "b", "B", "{}", "[3,4]"]);
    await index.upsert([]);
    expect(db.calls).toHaveLength(1);
  });

  it("queries by cosine distance and reads rows back, metadata as object or JSON text", async () => {
    const db = recorder([
      { id: "a", text: "A", metadata: { title: "t" }, score: "0.92" },
      { id: "b", text: "B", metadata: "{}", score: 0.1 },
    ]);
    const index = createPgVectorIndex({ query: db.query, table: "vecs" });
    const hits = await index.query([0.5, 0.5], { namespace: "u", limit: 2, minScore: 0.5 });
    expect(hits).toEqual([{ id: "a", text: "A", metadata: { title: "t" }, score: 0.92 }]);
    expect(db.calls[0]!.sql).toContain("ORDER BY embedding <=> $2::vector LIMIT $3");
    expect(db.calls[0]!.params).toEqual(["u", "[0.5,0.5]", 2]);
    await index.remove(["a"], { namespace: "u" });
    expect(db.calls[1]).toEqual({ sql: "DELETE FROM vecs WHERE namespace = $1 AND id = ANY($2::text[])", params: ["u", ["a"]] });
    expect((await index.get!(["a"], { namespace: "u" }))[0]).toEqual({ id: "a", text: "A", metadata: { title: "t" } });
    await index.clear!({ namespace: "u" });
    expect(db.calls.at(-1)).toEqual({ sql: "DELETE FROM vecs WHERE namespace = $1", params: ["u"] });
    expect(toPgVector([1, Number.NaN])).toBe("[1,0]");
  });
});
