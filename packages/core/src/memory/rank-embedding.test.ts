import { describe, expect, it } from "vitest";
import { ContextBuilder } from "../context/builder.js";
import { userMessage } from "../content/parts.js";
import { fakeEmbedder } from "../retrieval/embedding.fixtures.js";
import { createMemoryMemoryStore, createMemorySource, createRecallTool, type MemoryEntry } from "./memory.js";
import { memoryEmbeddingText, rankMemoryByEmbedding } from "./rank-embedding.js";

const FACTS: MemoryEntry[] = [
  { key: "home-city", value: "Lives in Taipei", updatedAt: 5 },
  { key: "diet", value: "Vegetarian, allergic to peanuts", updatedAt: 4 },
  { key: "stack", value: "Writes TypeScript at work", updatedAt: 3 },
  { key: "kids", value: "Has a daughter in primary school", updatedAt: 2 },
];

describe("rankMemoryByEmbedding", () => {
  it("orders facts by meaning, with no word in common with the query", async () => {
    const rank = rankMemoryByEmbedding(fakeEmbedder());
    expect((await rank(FACTS, "what should I cook for dinner tonight?"))[0]!.key).toBe("diet");
    expect((await rank(FACTS, "help me fix this python bug"))[0]!.key).toBe("stack");
    // Nothing dropped by default; the order of the rest is kept on ties.
    expect(await rank(FACTS, "what should I cook for dinner tonight?")).toHaveLength(4);
  });

  it("embeds a fact once per version: unchanged facts and repeated queries hit the cache, an edit re-embeds", async () => {
    const embedder = fakeEmbedder();
    const rank = rankMemoryByEmbedding(embedder);
    await rank(FACTS, "dinner ideas");
    expect(embedder.calls).toEqual([["dinner ideas", ...FACTS.map(memoryEmbeddingText)]]);
    await rank(FACTS, "dinner ideas");
    expect(embedder.calls).toHaveLength(1);
    const edited = FACTS.map((f) => (f.key === "diet" ? { ...f, value: "Eats meat again", updatedAt: 9 } : f));
    await rank(edited, "trip to tokyo");
    expect(embedder.calls[1]).toEqual(["trip to tokyo", "diet: Eats meat again"]);
  });

  it("re-embeds when a store keeps the same updatedAt but the text changed", async () => {
    const embedder = fakeEmbedder();
    const rank = rankMemoryByEmbedding(embedder);
    await rank([{ key: "k", value: "a" }], "q");
    await rank([{ key: "k", value: "b" }], "q");
    expect(embedder.calls[1]).toEqual(["k: b"]);
  });

  it("falls back to the lexical order when the embedder fails, and reports it", async () => {
    const embedder = fakeEmbedder();
    embedder.fail = true;
    const errors: unknown[] = [];
    const rank = rankMemoryByEmbedding(embedder, { onError: (e) => errors.push(e) });
    const ranked = await rank(FACTS, "which school does my daughter go to");
    expect(ranked[0]!.key).toBe("kids");
    expect(errors).toHaveLength(1);
  });

  it("minScore leaves out unrelated facts; an empty query keeps the order", async () => {
    const rank = rankMemoryByEmbedding(fakeEmbedder(), { minScore: 0.9 });
    expect((await rank(FACTS, "vegetarian dinner recipe")).map((f) => f.key)).toEqual(["diet"]);
    expect(await rank(FACTS, "  ")).toEqual(FACTS);
  });

  it("plugs into createMemorySource and createRecallTool as their rank", async () => {
    const store = createMemoryMemoryStore();
    for (const f of [...FACTS].reverse()) await store.set(f.key, f.value);
    const rank = rankMemoryByEmbedding(fakeEmbedder());
    const builder = new ContextBuilder({ identity: "T.", contextWindow: 32_000, sources: [createMemorySource(store, { rank, maxEntries: 1 })] });
    const built = await builder.build({ messages: [userMessage("plan a vegetarian lunch")], vars: {} });
    expect(built.system).toContain("- diet: Vegetarian, allergic to peanuts");
    expect(built.system).not.toContain("home-city");

    const recall = createRecallTool(store, { rank, limit: 1 });
    const out = (await recall.execute!({ about: "booking a flight and hotel" } as never, { vars: {} } as never)) as { memories: { key: string }[] };
    expect(out.memories).toHaveLength(1);
  });
});
