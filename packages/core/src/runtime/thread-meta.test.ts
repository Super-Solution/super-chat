import { afterEach, describe, expect, it } from "vitest";
import type { Message } from "../content/types.js";
import { applyMetaPatch, createLocalThreadStore, createMemoryThreadStore, createRestThreadStore, threadSnapshot, updateThreadMeta, type StoredThread, type ThreadMeta, type ThreadStore } from "./threads.js";

const user = (id: string, text: string): Message => ({ id, role: "user", parts: [{ type: "text", text }] });
const assistant = (id: string, text: string): Message => ({ id, role: "assistant", parts: [{ type: "text", text }] });

describe("threadSnapshot keeps what a person set", () => {
  const prior: ThreadMeta = { id: "t", title: "My name", titleLocked: true, createdAt: 1, updatedAt: 5, messageCount: 2, pinnedAt: 7, status: "waiting", readAt: 5 };

  it("carries the pin, the status and a chosen title across a save", () => {
    const { meta } = threadSnapshot("t", [user("u", "something else entirely")], prior);
    expect(meta).toMatchObject({ title: "My name", titleLocked: true, pinnedAt: 7, status: "waiting", createdAt: 1 });
  });

  it("an unlocked title still follows the first message", () => {
    const { meta } = threadSnapshot("t", [user("u", "new first line")], { ...prior, titleLocked: undefined, title: "old" });
    expect(meta.title).toBe("new first line");
    expect(meta.titleLocked).toBeUndefined();
  });

  it("moves the read mark up only when the thread was open", () => {
    const open = threadSnapshot("t", [user("u", "a")], prior, undefined, { read: true }).meta;
    expect(open.readAt).toBe(open.updatedAt);
    const away = threadSnapshot("t", [user("u", "a"), assistant("a", "b")], prior).meta;
    expect(away.readAt).toBe(5);
    expect(away.updatedAt).toBeGreaterThan(5); // so it reads as unread
  });

  it("a thread saved before readAt existed gets its old update as the read mark, so a background result is unread", () => {
    const old: ThreadMeta = { id: "t", createdAt: 1, updatedAt: 40, messageCount: 1 };
    expect(threadSnapshot("t", [user("u", "a")], old).meta.readAt).toBe(40);
    expect(threadSnapshot("t", [user("u", "a")]).meta.readAt).toBeUndefined();
  });
});

describe("applyMetaPatch", () => {
  const base: ThreadMeta = { id: "t", title: "a", createdAt: 1, updatedAt: 2, messageCount: 1, pinnedAt: 3, status: "x" };
  it("renames (trimmed, locked), pins, sets and clears a status, and ignores a blank title", () => {
    expect(applyMetaPatch(base, { title: "  New  " })).toMatchObject({ title: "New", titleLocked: true });
    expect(applyMetaPatch(base, { title: "   " }).title).toBe("a");
    expect(applyMetaPatch(base, { pinnedAt: null }).pinnedAt).toBeUndefined();
    expect(applyMetaPatch(base, { pinnedAt: 9 }).pinnedAt).toBe(9);
    expect(applyMetaPatch(base, { status: null }).status).toBeUndefined();
    expect(applyMetaPatch(base, { status: "y" }).status).toBe("y");
    expect(applyMetaPatch(base, { readAt: 8 }).readAt).toBe(8);
    expect(applyMetaPatch(base, { title: "x" }).updatedAt).toBe(2); // a change of metadata is not an update of the thread
  });
});

const sample = (id: string): StoredThread => threadSnapshot(id, [user("u", "hello"), assistant("a", "hi")]);

function behavesLikeAMetaStore(name: string, make: () => ThreadStore) {
  describe(`${name}: updateThreadMeta`, () => {
    it("changes the meta, leaves the messages and updatedAt alone, and reports a missing thread as undefined", async () => {
      const store = make();
      const t = sample("t1");
      await store.save(t);
      const meta = await updateThreadMeta(store, "t1", { pinnedAt: 99, status: "waiting", title: "Renamed" });
      expect(meta).toMatchObject({ pinnedAt: 99, status: "waiting", title: "Renamed", titleLocked: true, updatedAt: t.meta.updatedAt });
      const loaded = await store.load("t1");
      expect(loaded?.messages).toHaveLength(2);
      expect(loaded?.meta.status).toBe("waiting");
      expect((await store.list())[0]).toMatchObject({ id: "t1", pinnedAt: 99 });
      expect(await updateThreadMeta(store, "nope", { pinnedAt: 1 })).toBeUndefined();
    });
  });
}

behavesLikeAMetaStore("memory store", createMemoryThreadStore);

describe("local store", () => {
  const data = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
  afterEach(() => data.clear());
  behavesLikeAMetaStore("local store", () => createLocalThreadStore("tm"));
});

describe("a store without updateMeta", () => {
  it("falls back to load and save", async () => {
    const inner = createMemoryThreadStore();
    const bare: ThreadStore = { list: () => inner.list(), load: (id) => inner.load(id), save: (t) => inner.save(t), remove: (id) => inner.remove(id) };
    await bare.save(sample("t1"));
    expect((await updateThreadMeta(bare, "t1", { status: "s" }))?.status).toBe("s");
    expect((await bare.load("t1"))?.meta.status).toBe("s");
    expect(await updateThreadMeta(bare, "zz", { status: "s" })).toBeUndefined();
  });
});

describe("createRestThreadStore metaPatch", () => {
  function backend() {
    const rows = new Map<string, StoredThread>();
    const seen: string[] = [];
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      seen.push(`${method} ${url}`);
      const id = decodeURIComponent(url.split("/").pop()!);
      if (method === "PUT") {
        rows.set(id, JSON.parse(init.body as string));
        return new Response(null, { status: 204 });
      }
      if (method === "PATCH") {
        const t = rows.get(id);
        if (!t) return new Response(null, { status: 404 });
        const meta = applyMetaPatch(t.meta, JSON.parse(init.body as string));
        rows.set(id, { ...t, meta });
        return new Response(JSON.stringify(meta), { status: 200, headers: { "content-type": "application/json" } });
      }
      const row = rows.get(id);
      return row ? new Response(JSON.stringify(row), { status: 200 }) : new Response(null, { status: 404 });
    }) as unknown as typeof fetch;
    return { fetchImpl, seen, rows };
  }

  it("sends one PATCH with just the patch, and reads 404 as no such thread", async () => {
    const b = backend();
    const store = createRestThreadStore({ url: "/api/threads", fetchImpl: b.fetchImpl, metaPatch: true });
    await store.save(sample("t1"));
    b.seen.length = 0;
    const meta = await updateThreadMeta(store, "t1", { pinnedAt: 5 });
    expect(meta?.pinnedAt).toBe(5);
    expect(b.seen).toEqual(["PATCH /api/threads/t1"]);
    expect(await updateThreadMeta(store, "zz", { pinnedAt: 5 })).toBeUndefined();
  });

  it("without the flag a change is a load and a save, so a four-call backend keeps working", async () => {
    const b = backend();
    const store = createRestThreadStore({ url: "/api/threads", fetchImpl: b.fetchImpl });
    await store.save(sample("t1"));
    b.seen.length = 0;
    await updateThreadMeta(store, "t1", { status: "s" });
    expect(b.seen).toEqual(["GET /api/threads/t1", "PUT /api/threads/t1"]);
  });
});
