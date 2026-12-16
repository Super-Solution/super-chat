import { describe, expect, it } from "vitest";
import { ContextBuilder } from "../context/builder.js";
import { userMessage } from "../content/parts.js";
import type { Message } from "../content/types.js";
import { fakeEmbedder } from "../retrieval/embedding.fixtures.js";
import { createMemoryVectorIndex } from "../retrieval/vector.js";
import { TEMPORARY_CHAT_VAR } from "./memory.js";
import { createMemoryThreadStore, threadSnapshot, type StoredThread } from "../runtime/threads.js";
import {
  createPastChatIndex,
  createPastChatSearchTool,
  createPastChatsSource,
  fromSummarizer,
  threadDigest,
  type PastChatReference,
} from "./past-chats.js";

const say = (id: string, role: "user" | "assistant", text: string): Message => ({ id, role, parts: [{ type: "text", text }] });

function thread(id: string, turns: [string, string][], updatedAt = 1_000): StoredThread {
  const messages = turns.flatMap(([q, a], i) => [say(`${id}-u${i}`, "user", q), say(`${id}-a${i}`, "assistant", a)]);
  const t = threadSnapshot(id, messages);
  return { ...t, meta: { ...t.meta, updatedAt, createdAt: updatedAt - 10 } };
}

const DINNER = thread("t-dinner", [["Plan a vegetarian dinner for six, one guest is allergic to peanuts", "Here is a menu…"]], 3_000);
const DEPLOY = thread("t-deploy", [["Why does my typescript deploy fail to compile?", "Check the tsconfig…"]], 2_000);
const TRIP = thread("t-trip", [["Book a flight and hotel for the Tokyo trip", "Options…"]], 1_000);

const userVars = (userId: string) => ({ userId });

describe("threadDigest and fromSummarizer", () => {
  it("digests what the person said on the active branch, clipped", () => {
    expect(threadDigest(DINNER)).toBe("- Plan a vegetarian dinner for six, one guest is allergic to peanuts");
    expect(threadDigest(DINNER, 10)).toHaveLength(10);
    // A branched thread: only the head's path counts.
    const branched: StoredThread = {
      ...DINNER,
      messages: [
        { ...say("r", "user", "root question"), parentId: null },
        { ...say("old", "user", "abandoned branch"), parentId: "r" },
        { ...say("new", "user", "kept branch"), parentId: "r" },
      ],
      headId: "new",
    };
    expect(threadDigest(branched)).toBe("- root question\n- kept branch");
  });

  it("adapts a compaction Summarizer to a thread summarizer", async () => {
    const seen: Message[][] = [];
    const summarize = fromSummarizer(async (messages) => (seen.push([...messages]), "A summary."));
    expect(await summarize(DEPLOY, { vars: {} })).toBe("A summary.");
    expect(seen[0]!.map((m) => m.id)).toEqual(["t-deploy-u0", "t-deploy-a0"]);
  });
});

describe("createPastChatIndex", () => {
  it("finds earlier chats by meaning with an embedder, nearest first, with provenance", async () => {
    const index = createPastChatIndex({ embedder: fakeEmbedder() });
    for (const t of [DINNER, DEPLOY, TRIP]) expect(await index.indexThread(t)).toBe(true);
    const hits = await index.search("what should I cook for lunch tomorrow?");
    expect(hits[0]).toMatchObject({ threadId: "t-dinner", title: DINNER.meta.title, updatedAt: 3_000, firstMessageId: "t-dinner-u0" });
    expect(hits.map((h) => h.threadId)).not.toContain("t-trip");
  });

  it("is lexical without an embedder, CJK included", async () => {
    const index = createPastChatIndex();
    await index.indexThread(thread("zh", [["我們上次討論的素食晚餐菜單", "好的"]]));
    await index.indexThread(DEPLOY);
    expect((await index.search("素食晚餐還有什麼建議"))[0]!.threadId).toBe("zh");
    expect(await index.search("quantum physics")).toEqual([]);
  });

  it("summarizes a thread once per version, and again when it changes", async () => {
    let calls = 0;
    const index = createPastChatIndex({ summarize: (t) => (calls += 1, `summary of ${t.meta.id}`) });
    expect(await index.indexThread(DINNER)).toBe(true);
    expect(await index.indexThread(DINNER)).toBe(false);
    expect(calls).toBe(1);
    expect(await index.indexThread({ ...DINNER, meta: { ...DINNER.meta, updatedAt: 9_000 } })).toBe(true);
    expect(calls).toBe(2);
    expect((await index.list())[0]).toMatchObject({ threadId: "t-dinner", summary: "summary of t-dinner", updatedAt: 9_000 });
  });

  it("keeps each user's chats apart and refuses writes with no scope", async () => {
    const index = createPastChatIndex({ embedder: fakeEmbedder(), scope: (v) => v.userId as string | undefined });
    await index.indexThread(DINNER, { vars: userVars("ann") });
    await index.indexThread(DEPLOY, { vars: userVars("bob") });
    expect((await index.search("vegetarian dinner menu", { vars: userVars("bob") })).map((h) => h.threadId)).not.toContain("t-dinner");
    expect((await index.search("vegetarian dinner menu", { vars: userVars("ann") }))[0]!.threadId).toBe("t-dinner");
    expect(await index.search("vegetarian dinner menu", { vars: {} })).toEqual([]);
    await expect(index.indexThread(TRIP, { vars: {} })).rejects.toThrow(/No past-chat scope/);
    await index.clear({ vars: userVars("ann") });
    expect(await index.search("vegetarian dinner menu", { vars: userVars("ann") })).toEqual([]);
    expect(await index.list({ vars: userVars("bob") })).toHaveLength(1);
  });

  it("opts a thread out with shouldIndex, removing it if it was indexed", async () => {
    let allow = true;
    const index = createPastChatIndex({ shouldIndex: () => allow });
    await index.indexThread(DINNER);
    allow = false;
    expect(await index.indexThread({ ...DINNER, meta: { ...DINNER.meta, updatedAt: 9_999 } })).toBe(false);
    expect(await index.list()).toEqual([]);
  });

  it("falls back to lexical search when the embedder fails, and recovers the vector later", async () => {
    const embedder = fakeEmbedder();
    const errors: string[] = [];
    const vectors = createMemoryVectorIndex();
    const index = createPastChatIndex({ embedder, index: vectors, onError: (_e, c) => errors.push(c.phase) });
    embedder.fail = true;
    expect(await index.indexThread(DINNER)).toBe(true);
    expect((await index.search("vegetarian dinner"))[0]!.threadId).toBe("t-dinner");
    expect(errors).toEqual(["embed", "search"]);
    embedder.fail = false;
    // Still unembedded, but searchable by meaning now that the embedder is back.
    expect((await index.search("what should I cook"))[0]!.threadId).toBe("t-dinner");
    // The next index pass writes the missing vector.
    await index.indexThread(DINNER);
    expect(await vectors.get!(["t-dinner"])).toHaveLength(1);
  });

  it("reads what a persistent index already has instead of summarizing again", async () => {
    const vectors = createMemoryVectorIndex();
    let calls = 0;
    const summarize = () => (calls += 1, "Vegetarian dinner plan with no peanuts.");
    await createPastChatIndex({ embedder: fakeEmbedder(), index: vectors, summarize }).indexThread(DINNER);
    // A new process over the same index.
    const again = createPastChatIndex({ embedder: fakeEmbedder(), index: vectors, summarize });
    expect(await again.indexThread(DINNER)).toBe(false);
    expect(calls).toBe(1);
    expect((await again.list())[0]).toMatchObject({ threadId: "t-dinner", summary: "Vegetarian dinner plan with no peanuts.", updatedAt: 3_000 });
  });

  it("never indexes a thread saved as temporary", async () => {
    const index = createPastChatIndex();
    expect(await index.indexThread({ ...DINNER, meta: { ...DINNER.meta, temporary: true } as never })).toBe(false);
    expect(await index.list()).toEqual([]);
  });

  it("a summarizer that fails or returns nothing leaves the thread out", async () => {
    const errors: string[] = [];
    const failing = createPastChatIndex({ summarize: () => Promise.reject(new Error("model down")), onError: (_e, c) => errors.push(`${c.phase}:${c.threadId}`) });
    expect(await failing.indexThread(DINNER)).toBe(false);
    expect(errors).toEqual(["summarize:t-dinner"]);
    const empty = createPastChatIndex({ summarize: () => "  " });
    expect(await empty.indexThread(DINNER)).toBe(false);
    expect(await empty.list()).toEqual([]);
  });

  it("syncs with a thread store: new and changed threads indexed, deleted ones removed, excluded ones skipped", async () => {
    const store = createMemoryThreadStore();
    for (const t of [DINNER, DEPLOY, TRIP]) await store.save(t);
    const index = createPastChatIndex({ embedder: fakeEmbedder() });
    expect(await index.sync(store, { exclude: ["t-trip"] })).toEqual({ indexed: ["t-dinner", "t-deploy"], skipped: ["t-trip"], removed: [] });
    await store.remove("t-deploy");
    const second = await index.sync(store);
    expect(second.removed).toEqual(["t-deploy"]);
    expect(second.indexed).toEqual(["t-trip"]);
    expect(second.skipped).toEqual(["t-dinner"]);
    expect(await index.sync(store, { limit: 1 })).toEqual({ indexed: [], skipped: ["t-dinner"], removed: [] });
  });

  it("leaves out the thread in progress by id or by its first message", async () => {
    const index = createPastChatIndex();
    await index.indexThread(DINNER);
    expect(await index.search("vegetarian dinner", { excludeThreadIds: ["t-dinner"] })).toEqual([]);
    expect(await index.search("vegetarian dinner", { excludeFirstMessageId: "t-dinner-u0" })).toEqual([]);
  });
});

describe("createPastChatsSource", () => {
  async function indexed() {
    const index = createPastChatIndex({ embedder: fakeEmbedder(), scope: (v) => v.userId as string | undefined });
    for (const t of [DINNER, DEPLOY, TRIP]) await index.indexThread(t, { vars: userVars("ann") });
    return index;
  }
  const build = (source: ReturnType<typeof createPastChatsSource>, text: string, vars: Record<string, unknown>, messages?: Message[]) =>
    new ContextBuilder({ identity: "T.", contextWindow: 32_000, sources: [source] }).build({ messages: messages ?? [userMessage(text)], vars });

  it("injects the relevant summaries with thread provenance and reports what it referenced", async () => {
    const refs: PastChatReference[][] = [];
    const source = createPastChatsSource(await indexed(), { onReference: (r) => refs.push(r) });
    const built = await build(source, "any ideas for what to cook this weekend?", userVars("ann"));
    expect(built.system).toContain(`[${DINNER.meta.title}] (thread t-dinner, ${new Date(3_000).toISOString().slice(0, 10)})`);
    expect(built.system).toContain("allergic to peanuts");
    expect(built.system).not.toContain("t-deploy");
    expect(built.trace.entries.some((e) => e.id === "past-chats" && e.status === "included")).toBe(true);
    expect(refs[0]![0]).toMatchObject({ threadId: "t-dinner", title: DINNER.meta.title, updatedAt: 3_000 });
  });

  it("stays within its token budget, clipping summaries", async () => {
    const long = thread("t-long", [["vegetarian dinner " + "recipe notes ".repeat(400), "ok"]], 5_000);
    const index = createPastChatIndex({ embedder: fakeEmbedder(), maxSummaryChars: 10_000 });
    await index.indexThread(long);
    await index.indexThread(DINNER);
    const source = createPastChatsSource(index, { maxTokens: 200 });
    const result = await source.run({ messages: [userMessage("what was that dinner recipe?")], query: "what was that dinner recipe?", vars: {} });
    expect(result.layers![0]!.tokens).toBeLessThanOrEqual(200);
    expect(result.layers![0]!.text).toContain("…");
  });

  it("is off for a thread that opts out, a temporary chat, a short query or another user", async () => {
    const source = createPastChatsSource(await indexed());
    const q = "any ideas for what to cook this weekend?";
    expect((await build(source, q, { userId: "ann", pastChats: false })).system).not.toContain("t-dinner");
    expect((await build(source, q, { userId: "ann", temporaryChat: true })).system).not.toContain("t-dinner");
    expect((await build(source, q, { userId: "ann", [TEMPORARY_CHAT_VAR]: true })).system).not.toContain("t-dinner");
    expect((await build(source, "hi", userVars("ann"))).system).not.toContain("t-dinner");
    expect((await build(source, q, userVars("bob"))).system).not.toContain("t-dinner");
  });

  it("never references the conversation in progress", async () => {
    const source = createPastChatsSource(await indexed());
    const q = "more vegetarian dinner ideas please";
    expect((await build(source, q, { userId: "ann", threadId: "t-dinner" })).system).not.toContain("t-dinner");
    // Same thread, id unknown to vars: recognised by its first message.
    const continuing = [...DINNER.messages, userMessage(q)];
    expect((await build(source, q, userVars("ann"), continuing)).system).not.toContain("(thread t-dinner");
  });
});

describe("createPastChatSearchTool", () => {
  it("is a read that returns matching chats with id, title, date and summary", async () => {
    const index = createPastChatIndex({ embedder: fakeEmbedder() });
    for (const t of [DINNER, DEPLOY]) await index.indexThread(t);
    const tool = createPastChatSearchTool(index);
    expect(tool.side).toBe("read");
    const out = (await tool.execute!({ query: "the typescript compile error" }, { vars: {}, callId: "c" })) as { chats: { threadId: string; date: string }[] };
    expect(out.chats[0]).toMatchObject({ threadId: "t-deploy", date: new Date(2_000).toISOString().slice(0, 10) });
    expect(tool.display!.summary!(out as never)).toBe(`${out.chats.length} ${out.chats.length === 1 ? "chat" : "chats"}`);
  });

  it("refuses an empty query, says when it is off, and leaves out the current thread", async () => {
    const index = createPastChatIndex();
    await index.indexThread(DINNER);
    const tool = createPastChatSearchTool(index);
    expect(await tool.execute!({}, { vars: {}, callId: "c" })).toMatchObject({ failure: "invalid-input" });
    expect(await tool.execute!({ query: "vegetarian dinner" }, { vars: { pastChats: false }, callId: "c" })).toMatchObject({ chats: [] });
    expect(await tool.execute!({ query: "vegetarian dinner" }, { vars: { threadId: "t-dinner" }, callId: "c" })).toEqual({ chats: [] });
  });
});
