// A thread's pin, name and status belong to the person, not to the next save.

import { describe, expect, it } from "vitest";
import { ContextBuilder, ToolRegistry, createMemoryThreadStore, createOpenAIProvider, threadIsUnread, threadSnapshot, type StoredThread, type Transport } from "@supersolutions/super-harness-core";
import { AgentClient } from "./client.js";

const respond = (text: string) => ({
  id: "r",
  object: "response",
  created_at: 0,
  model: "gpt-5.2",
  status: "completed",
  output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
  usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
});
const transport: Transport = {
  kind: "custom",
  credentialSafe: true,
  async fetch() {
    return new Response(JSON.stringify(respond("ok")), { status: 200, headers: { "content-type": "application/json" } });
  },
};
const flush = () => new Promise((r) => setTimeout(r, 5));

function make(threadStore = createMemoryThreadStore()) {
  const client = new AgentClient({
    provider: createOpenAIProvider({ transport, dialect: "responses" }),
    model: "gpt-5.2",
    contextBuilder: new ContextBuilder({ identity: "Test.", contextWindow: 32_000, sources: [] }),
    tools: new ToolRegistry(),
    toolResolution: { presets: [] },
    mode: "sync",
    threadStore,
  });
  return { client, threadStore };
}

describe("thread metadata through the client", () => {
  it("a pin, a status and a chosen name survive the next save of the open thread", async () => {
    const { client, threadStore } = make();
    await client.send("first question");
    await flush();
    const id = client.store.get().id;
    await client.updateThreadMeta(id, { pinnedAt: 42, status: "waiting", title: "Lease for Ann" });
    await client.send("second question");
    await flush();
    const [meta] = await threadStore.list();
    expect(meta).toMatchObject({ id, pinnedAt: 42, status: "waiting", title: "Lease for Ann", titleLocked: true, messageCount: 4 });
  });

  it("the open thread reads as read after each save", async () => {
    const { client, threadStore } = make();
    await client.send("hi");
    await flush();
    const [meta] = await threadStore.list();
    expect(threadIsUnread(meta!)).toBe(false);
    expect(meta!.readAt).toBe(meta!.updatedAt);
  });

  it("opening an unread thread marks it read", async () => {
    const store = createMemoryThreadStore();
    const t = threadSnapshot("t1", [{ id: "u", role: "user", parts: [{ type: "text", text: "q" }] }, { id: "a", role: "assistant", parentId: "u", parts: [{ type: "text", text: "a" }] }]);
    const unread: StoredThread = { ...t, meta: { ...t.meta, readAt: t.meta.updatedAt - 1000 } };
    await store.save(unread);
    expect(threadIsUnread((await store.list())[0]!)).toBe(true);
    const { client } = make(store);
    await client.openThread("t1");
    await flush();
    expect(threadIsUnread((await store.list())[0]!)).toBe(false);
  });

  it("resolves undefined for a thread that is not saved or when there is no store", async () => {
    const { client } = make();
    expect(await client.updateThreadMeta("nope", { pinnedAt: 1 })).toBeUndefined();
    const bare = new AgentClient({ ...client.getConfig(), threadStore: undefined });
    expect(await bare.updateThreadMeta("x", { pinnedAt: 1 })).toBeUndefined();
  });
});
