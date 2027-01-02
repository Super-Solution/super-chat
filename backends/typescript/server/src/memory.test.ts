import { describe, expect, it, vi } from "vitest";
import {
  createMemoryMemoryStore,
  createMemorySource,
  createRememberTool,
  createRestMemoryStore,
  scopedMemoryStore,
  type MemoryStore,
} from "@supersolutions/super-chat-core";
import { createMemoryHandler, createSqlMemoryStore, memorySqlSchema, type SqlQuery } from "./memory.js";

/** A store per user, and a handler that reads the user from an `x-user` header (standing in for a session). */
function setup(over: Partial<Parameters<typeof createMemoryHandler>[1]> = {}) {
  const store = scopedMemoryStore({ scope: (v) => v.userId as string, create: () => createMemoryMemoryStore() });
  const handler = createMemoryHandler(store, {
    scope: (req) => {
      const user = req.headers.get("x-user");
      return user ? { userId: user } : false;
    },
    ...over,
  });
  /** A `fetch` that hands every request to the handler, as a same-origin route would. */
  const fetchVia = (user?: string) =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (user) headers.set("x-user", user);
      return handler(new Request(new URL(String(input), "http://app.local"), { ...init, headers }));
    }) as typeof fetch;
  return { store, handler, fetchVia };
}

const req = (path: string, init: RequestInit & { user?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.user !== undefined) headers.set("x-user", init.user);
  return new Request(`http://app.local${path}`, { ...init, headers });
};

describe("createRestMemoryStore + createMemoryHandler", () => {
  it("round-trips list, set, remove and restore through the handler", async () => {
    const { fetchVia } = setup();
    const rest = createRestMemoryStore({ baseUrl: "/api/memory", fetch: fetchVia("ann") });
    await rest.set("preferred-language", "zh-TW", undefined, { source: "model" });
    // The list is newest first; two writes in one millisecond have no order.
    await new Promise((done) => setTimeout(done, 2));
    await rest.set("tone", "brief");
    let list = await rest.list();
    expect(list.map((e) => e.key)).toEqual(["tone", "preferred-language"]);
    expect(list[1]).toMatchObject({ value: "zh-TW", source: "model" });
    await rest.remove("tone");
    list = await rest.list();
    expect(list.map((e) => e.key)).toEqual(["preferred-language"]);
    await rest.restore!([{ key: "tone", value: "brief", updatedAt: 5, source: "user" }]);
    list = await rest.list();
    expect(list.at(-1)).toEqual({ key: "tone", value: "brief", updatedAt: 5, source: "user" });
  });

  it("scopes by the session, not by anything the browser sends", async () => {
    const { fetchVia } = setup();
    const ann = createRestMemoryStore({ baseUrl: "/api/memory", fetch: fetchVia("ann") });
    // Bob's client claims to be Ann in vars and in a header of its own; the session says Bob.
    const bob = createRestMemoryStore({ baseUrl: "/api/memory", fetch: fetchVia("bob"), headers: () => ({ "x-claimed-user": "ann" }) });
    await ann.set("secret", "ann's fact");
    expect(await bob.list({ userId: "ann" })).toEqual([]);
    await bob.set("secret", "bob's fact", { userId: "ann" });
    expect((await ann.list())[0]!.value).toBe("ann's fact");
  });

  it("refuses a request with no session", async () => {
    const { handler } = setup();
    expect((await handler(req("/api/memory"))).status).toBe(401);
    const rest = createRestMemoryStore({ baseUrl: "/api/memory", fetch: setup().fetchVia() });
    await expect(rest.list()).rejects.toThrow(/401/);
  });

  it("lets scope answer with its own Response", async () => {
    const { handler } = setup({ scope: () => new Response("slow down", { status: 429 }) });
    expect((await handler(req("/api/memory", { user: "ann" }))).status).toBe(429);
  });

  it("validates keys, values, sources, methods and paths", async () => {
    const { handler, store } = setup();
    const put = (key: string, body: unknown) => handler(req(`/api/memory/${encodeURIComponent(key)}`, { method: "PUT", user: "ann", body: JSON.stringify(body) }));
    expect((await put("k", { value: "" })).status).toBe(400);
    expect((await put("k", { value: "x".repeat(2001) })).status).toBe(400);
    expect((await put("k".repeat(101), { value: "v" })).status).toBe(400);
    expect((await handler(req("/api/memory/k", { method: "PUT", user: "ann", body: "{not json" }))).status).toBe(400);
    // A browser cannot claim a fact is the host's seed or a shared one.
    expect((await put("k", { value: "v", source: "shared" })).status).toBe(204);
    expect((await store.list({ userId: "ann" }))[0]!.source).toBeUndefined();
    expect((await put("a/b", { value: "v" })).status).toBe(204);
    expect((await store.list({ userId: "ann" })).some((e) => e.key === "a/b")).toBe(true);
    expect((await handler(req("/api/memory/k", { method: "GET", user: "ann" }))).status).toBe(405);
    expect((await handler(req("/api/memory", { method: "DELETE", user: "ann" }))).headers.get("allow")).toBe("GET, POST");
    expect((await handler(req("/api/other", { user: "ann" }))).status).toBe(404);
    expect((await handler(req("/api/memory/a/b", { user: "ann" }))).status).toBe(404);
  });

  it("bounds the body and the restore size", async () => {
    const { handler } = setup({ maxBodyBytes: 100, maxRestoreEntries: 2 });
    const big = await handler(req("/api/memory/k", { method: "PUT", user: "ann", body: JSON.stringify({ value: "x".repeat(200) }) }));
    expect(big.status).toBe(413);
    const { handler: h2 } = setup({ maxRestoreEntries: 1 });
    const entries = [{ key: "a", value: "1", updatedAt: 1 }, { key: "b", value: "2", updatedAt: 2 }];
    expect((await h2(req("/api/memory", { method: "POST", user: "ann", body: JSON.stringify({ entries }) }))).status).toBe(413);
    expect((await h2(req("/api/memory", { method: "POST", user: "ann", body: JSON.stringify({ entries: [{ key: "a" }] }) }))).status).toBe(400);
  });

  it("answers a store failure with a plain 500 and reports it", async () => {
    const onError = vi.fn();
    const broken: MemoryStore = { list: async () => Promise.reject(new Error("db down: password=hunter2")), set: async () => {}, remove: async () => {} };
    const handler = createMemoryHandler(broken, { scope: () => ({}), onError });
    const res = await handler(req("/api/memory"));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("hunter2");
    expect(onError).toHaveBeenCalledWith(expect.any(Error), "list");
  });

  it("restores through set, oldest first, when the store has no restore", async () => {
    const calls: string[] = [];
    const plain: MemoryStore = { list: async () => [], set: async (k) => void calls.push(k), remove: async () => {} };
    const handler = createMemoryHandler(plain, { scope: () => ({}) });
    const entries = [{ key: "new", value: "1", updatedAt: 9 }, { key: "old", value: "2", updatedAt: 1 }];
    expect((await handler(req("/api/memory", { method: "POST", body: JSON.stringify({ entries }) }))).status).toBe(204);
    expect(calls).toEqual(["old", "new"]);
  });

  it("requires a scope function", () => {
    expect(() => createMemoryHandler(createMemoryMemoryStore(), {} as never)).toThrow(/scope/);
  });

  it("notifies the client store's subscribers on its own writes, and on invalidate()", async () => {
    const rest = createRestMemoryStore({ baseUrl: "/api/memory", fetch: setup().fetchVia("ann") });
    const listener = vi.fn();
    const off = rest.subscribe!(listener);
    await rest.set("a", "1");
    rest.invalidate();
    off();
    await rest.remove("a");
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("works as the store behind the memory source and the remember tool", async () => {
    const rest = createRestMemoryStore({ baseUrl: "/api/memory/", fetch: setup().fetchVia("ann") });
    const tool = createRememberTool(rest);
    await tool.execute!({ key: "units", value: "metric" }, { vars: {}, signal: new AbortController().signal } as never);
    const out = await createMemorySource(rest).run({ messages: [], query: "", vars: {} });
    expect(out.layers?.[0]?.text).toContain("- units: metric");
  });

  it("sends headers from a function of vars", async () => {
    const fetchImpl = vi.fn(async () => new Response("[]", { status: 200 }));
    const rest = createRestMemoryStore({ baseUrl: "https://api.example/memory", fetch: fetchImpl as never, headers: (vars) => ({ "x-workspace": String(vars?.ws) }) });
    await rest.list({ ws: "w1" });
    expect(fetchImpl).toHaveBeenCalledWith("https://api.example/memory", expect.objectContaining({ method: "GET", headers: expect.objectContaining({ "x-workspace": "w1" }) }));
  });

  it("throws on a malformed list response", async () => {
    const rest = createRestMemoryStore({ baseUrl: "/m", fetch: (async () => new Response('{"nope":1}')) as never });
    await expect(rest.list()).rejects.toThrow(/not a list/);
  });
});

/** Just enough of Postgres for the five statements the SQL store sends. */
function fakePg() {
  type Row = { scope: string; key: string; value: string; source: string | null; updated_at: number };
  const rows: Row[] = [];
  const statements: string[] = [];
  const query: SqlQuery = async (text, params) => {
    statements.push(text);
    const sql = text.replace(/\s+/g, " ").trim();
    if (sql.startsWith("SELECT")) {
      const [scope, limit] = params as [string, number];
      return { rows: rows.filter((r) => r.scope === scope).sort((a, b) => b.updated_at - a.updated_at).slice(0, limit) };
    }
    if (sql.startsWith("INSERT")) {
      const [scope, key, value, source, updated_at] = params as [string, string, string, string | null, number];
      const at = rows.findIndex((r) => r.scope === scope && r.key === key);
      const row = { scope, key, value, source, updated_at };
      if (at >= 0) rows[at] = row;
      else rows.push(row);
      return { rows: [] };
    }
    if (sql.startsWith("DELETE") && sql.includes("OFFSET")) {
      const [scope, offset] = params as [string, number];
      const keep = new Set(rows.filter((r) => r.scope === scope).sort((a, b) => b.updated_at - a.updated_at).slice(0, offset).map((r) => r.key));
      for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i]!.scope === scope && !keep.has(rows[i]!.key)) rows.splice(i, 1);
      return { rows: [] };
    }
    if (sql.startsWith("DELETE")) {
      const [scope, key] = params as [string, string];
      const at = rows.findIndex((r) => r.scope === scope && r.key === key);
      if (at >= 0) rows.splice(at, 1);
      return { rows: [] };
    }
    throw new Error(`unexpected SQL: ${sql}`);
  };
  return { query, rows, statements };
}

describe("createSqlMemoryStore", () => {
  it("keeps a row per fact per scope, newest first, and evicts past the cap", async () => {
    const pg = fakePg();
    const store = createSqlMemoryStore({ query: pg.query, scope: (v) => v.userId as string, maxEntries: 2 });
    await store.set("a", "1", { userId: "ann" }, { source: "model" });
    await new Promise((r) => setTimeout(r, 2));
    await store.set("b", "2", { userId: "ann" });
    await new Promise((r) => setTimeout(r, 2));
    await store.set("c", "3", { userId: "ann" });
    await store.set("a", "other user", { userId: "bob" });
    expect((await store.list({ userId: "ann" })).map((e) => e.key)).toEqual(["c", "b"]);
    const bob = await store.list({ userId: "bob" });
    expect(bob).toEqual([expect.objectContaining({ key: "a", value: "other user" })]);
    expect(bob[0]!.source).toBeUndefined();
    await store.remove("c", { userId: "ann" });
    expect((await store.list({ userId: "ann" })).map((e) => e.key)).toEqual(["b"]);
  });

  it("restores with the entries' own timestamps and sources", async () => {
    const pg = fakePg();
    const store = createSqlMemoryStore({ query: pg.query, scope: (v) => v.userId as string });
    await store.restore!([{ key: "x", value: "1", updatedAt: 42, source: "seed" }], { userId: "ann" });
    expect(await store.list({ userId: "ann" })).toEqual([{ key: "x", value: "1", updatedAt: 42, source: "seed" }]);
  });

  it("lists nothing and refuses writes without a scope", async () => {
    const store = createSqlMemoryStore({ query: fakePg().query, scope: (v) => v.userId as string });
    expect(await store.list({})).toEqual([]);
    await expect(store.set("a", "1", {})).rejects.toThrow(/scope/);
  });

  it("only takes safe table names, and uses parameters for every value", async () => {
    expect(() => createSqlMemoryStore({ query: fakePg().query, scope: () => "s", table: "x; DROP TABLE y" })).toThrow(/safe table/);
    const pg = fakePg();
    const store = createSqlMemoryStore({ query: pg.query, scope: () => "s", table: "app.memory" });
    await store.set("k'; --", "v'); DROP", {});
    for (const s of pg.statements) {
      expect(s).not.toContain("DROP");
      expect(s).toContain("app.memory");
    }
    expect(memorySqlSchema("app.memory")).toContain("CREATE TABLE IF NOT EXISTS app.memory");
    expect(memorySqlSchema()).toContain("PRIMARY KEY (scope, key)");
  });
});
