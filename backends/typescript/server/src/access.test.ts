// Personal access tokens, and the MCP door they open: who a call runs as, what stops it, what is logged.

import { describe, expect, it, vi } from "vitest";
import { McpClient, createHttpTransport, defineAction } from "@supersolutions/super-chat-core";
import { createAccessTokenHandler, createAccessTokens, createMemoryAccessTokenStore, type AccessTokensOptions } from "./access.js";
import { createRateLimiter } from "./limit.js";
import { createMcpServer, type McpCallRecord, type McpServerConfig } from "./mcp-server.js";

const DAY = 86_400_000;

function make(options: Partial<AccessTokensOptions> = {}) {
  let at = 1_000_000;
  const store = createMemoryAccessTokenStore();
  const tokens = createAccessTokens({ store, now: () => at, ...options });
  return { tokens, store, advance: (ms: number) => (at += ms) };
}

describe("access tokens", () => {
  it("returns the token once and stores only its hash", async () => {
    const { tokens, store } = make();
    const { token, record } = await tokens.issue("u1", { name: "  laptop " });
    expect(token).toMatch(/^sct_[A-Za-z0-9_-]{43}$/);
    expect(record).toMatchObject({ name: "laptop", hint: token.slice(-4), expiresAt: record.createdAt + 90 * DAY });
    expect(record).not.toHaveProperty("hash");
    const [stored] = await store.list("u1");
    expect(stored!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(JSON.stringify(await tokens.list("u1"))).not.toContain(stored!.hash);
  });

  it("verifies until it expires or is revoked, and only its owner can revoke it", async () => {
    const { tokens, advance } = make();
    const a = await tokens.issue("u1", { name: "a", days: 1 });
    const b = await tokens.issue("u1", { name: "b" });
    expect(await tokens.verify(a.token)).toEqual({ subject: "u1", vars: { userId: "u1" }, tokenId: a.record.id });
    expect(await tokens.verify(`${a.token}x`)).toBeUndefined();
    expect(await tokens.verify("not-a-token")).toBeUndefined();
    expect(await tokens.revoke("u2", b.record.id)).toBe(false);
    expect(await tokens.verify(b.token)).toBeDefined();
    expect(await tokens.revoke("u1", b.record.id)).toBe(true);
    expect(await tokens.verify(b.token)).toBeUndefined();
    advance(DAY);
    expect(await tokens.verify(a.token)).toBeUndefined();
    expect(await tokens.list("u1")).toEqual([]);
  });

  it("refuses a bad name or life, caps live tokens, and `vars` can refuse a person", async () => {
    const off = new Set<string>();
    const { tokens } = make({ maxPerSubject: 1, vars: (s) => (off.has(s) ? undefined : { userId: s, team: "t1" }) });
    await expect(tokens.issue("u1", { name: " " })).rejects.toMatchObject({ code: "invalid_name" });
    await expect(tokens.issue("u1", { name: "a", days: 366 })).rejects.toMatchObject({ code: "invalid_days" });
    await expect(tokens.issue("u1", { name: "a", days: 1.5 })).rejects.toMatchObject({ code: "invalid_days" });
    const { token } = await tokens.issue("u1", { name: "a" });
    await expect(tokens.issue("u1", { name: "b" })).rejects.toMatchObject({ code: "too_many" });
    expect((await tokens.verify(token))?.vars).toEqual({ userId: "u1", team: "t1" });
    off.add("u1");
    expect(await tokens.verify(token)).toBeUndefined();
  });

  it("serves the account page's routes for the signed-in person only", async () => {
    const { tokens } = make();
    const handle = createAccessTokenHandler(tokens, { subject: (req) => req.headers.get("x-user") ?? false });
    const call = (path: string, init: RequestInit & { user?: string } = {}) =>
      handle(new Request(`http://app.local${path}`, { ...init, headers: { ...(init.user ? { "x-user": init.user } : {}), ...init.headers } }));
    const post = (body: string, type = "application/json") => call("/api/tokens", { method: "POST", user: "u1", body, headers: { "content-type": type } });

    expect((await call("/api/tokens")).status).toBe(401);
    expect((await post("name=x", "application/x-www-form-urlencoded")).status).toBe(415);
    expect((await post("{")).status).toBe(400);
    expect((await post(JSON.stringify({ name: "a", days: "90" }))).status).toBe(400);
    const issued = await post(JSON.stringify({ name: "a" }));
    expect(issued.status).toBe(201);
    expect(issued.headers.get("cache-control")).toBe("no-store");
    const { token, record } = (await issued.json()) as { token: string; record: { id: string } };
    expect(await tokens.verify(token)).toBeDefined();
    expect(await (await call("/api/tokens", { user: "u2" })).json()).toEqual([]);
    expect((await call(`/api/tokens/${record.id}`, { method: "DELETE", user: "u2" })).status).toBe(404);
    expect((await call(`/api/tokens/${record.id}`, { method: "DELETE", user: "u1" })).status).toBe(204);
    expect((await call("/api/tokens", { method: "PUT", user: "u1" })).status).toBe(405);
    expect((await call("/api/other", { user: "u1" })).status).toBe(404);
  });
});

describe("createRateLimiter", () => {
  it("allows `max` in a window and says how long to wait", () => {
    let at = 0;
    const limit = createRateLimiter({ max: 2, windowMs: 1000, now: () => at });
    expect(limit("a")).toBe(0);
    at = 400;
    expect(limit("a")).toBe(0);
    expect(limit("a")).toBe(600);
    expect(limit("b")).toBe(0);
    at = 1000;
    expect(limit("a")).toBe(0);
    expect(limit("a")).toBe(400);
  });
});

const whoami = defineAction({
  name: "whoami",
  description: "Who the call runs as.",
  input: { type: "object", properties: {}, additionalProperties: false },
  side: "read",
  presets: ["observer"],
  run: (_input, ctx) => ({ userId: ctx.vars?.["userId"] ?? null }),
});

function door(config: Partial<McpServerConfig> = {}) {
  const { tokens } = make();
  const calls: McpCallRecord[] = [];
  const server = createMcpServer({ actions: [whoami], presets: ["observer"], authenticate: tokens.authenticate, onCall: (r) => void calls.push(r), ...config });
  const client = (token: string) =>
    new McpClient({
      transport: createHttpTransport({
        baseUrl: "http://app.local/mcp",
        headers: { authorization: `Bearer ${token}` },
        fetchImpl: (async (url: string, init: RequestInit) => server.handle(new Request(url, init))) as typeof fetch,
      }),
    });
  const rpc = (token: string, body: unknown, session?: string) =>
    server.handle(
      new Request("http://app.local/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(session ? { "mcp-session-id": session } : {}) },
        body: JSON.stringify(body),
      }),
    );
  return { tokens, server, client, rpc, calls };
}

const call = (name: string, args: unknown = {}) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

describe("an MCP door for people's own agents", () => {
  it("runs a call as the token's person, over the repo's own client, and logs it without its data", async () => {
    const authorize = vi.fn(() => true);
    const { tokens, client, calls } = door({ authorize });
    const { token, record } = await tokens.issue("u1", { name: "a" });
    const mcp = client(token);
    await mcp.connect();
    const result = await mcp.callTool("whoami", {});
    expect(result.structuredContent).toEqual({ userId: "u1" });
    expect(authorize).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ subject: "u1", via: "mcp" }));
    expect(calls).toEqual([expect.objectContaining({ subject: "u1", tokenId: record.id, tool: "whoami", side: "read", outcome: "ok" })]);
    expect(Object.keys(calls[0]!).sort()).toEqual(["at", "ms", "outcome", "side", "subject", "tokenId", "tool"]);
  });

  it("refuses no token and a revoked one", async () => {
    const { tokens, rpc } = door();
    expect((await rpc("sct_nope", call("whoami"))).status).toBe(401);
    const { token, record } = await tokens.issue("u1", { name: "a" });
    expect((await rpc(token, call("whoami"))).status).toBe(200);
    await tokens.revoke("u1", record.id);
    expect((await rpc(token, call("whoami"))).status).toBe(401);
  });

  it("limits each person, counting unknown names, across their tokens", async () => {
    const { tokens, rpc, calls } = door({ limit: createRateLimiter({ max: 2 }) });
    const a = await tokens.issue("u1", { name: "a" });
    const b = await tokens.issue("u1", { name: "b" });
    const other = await tokens.issue("u2", { name: "c" });
    await rpc(a.token, call("whoami"));
    await rpc(b.token, call("nothing"));
    const third = (await (await rpc(a.token, call("whoami"))).json()) as { result: { isError: boolean; content: { text: string }[] } };
    expect(third.result.isError).toBe(true);
    expect(third.result.content[0]!.text).toMatch(/Too many calls\. Try again in \d+ seconds\./);
    expect(((await (await rpc(other.token, call("whoami"))).json()) as { result: { isError?: boolean } }).result.isError).toBeUndefined();
    expect(calls.map((c) => c.outcome)).toEqual(["ok", "unknown", "limited", "ok"]);
  });

  it("limits at 60 a minute unless told otherwise", async () => {
    const { tokens, rpc, calls } = door();
    const { token } = await tokens.issue("u1", { name: "a" });
    for (let i = 0; i < 61; i += 1) await rpc(token, call("whoami"));
    expect(calls.filter((c) => c.outcome === "ok")).toHaveLength(60);
    expect(calls.at(-1)!.outcome).toBe("limited");
  });

  it("can be switched off for everyone or for one caller", async () => {
    const off = door({ enabled: false });
    const { token } = await off.tokens.issue("u1", { name: "a" });
    expect((await off.rpc(token, call("whoami"))).status).toBe(403);

    const some = door({ enabled: (identity) => identity?.subject !== "u1" });
    const one = await some.tokens.issue("u1", { name: "a" });
    const two = await some.tokens.issue("u2", { name: "a" });
    expect((await some.rpc(one.token, call("whoami"))).status).toBe(403);
    expect((await some.rpc(two.token, call("whoami"))).status).toBe(200);
  });

  it("keeps a session to the person who opened it", async () => {
    const { tokens, rpc } = door();
    const one = await tokens.issue("u1", { name: "a" });
    const two = await tokens.issue("u2", { name: "a" });
    const opened = await rpc(one.token, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    const session = opened.headers.get("mcp-session-id")!;
    expect((await rpc(one.token, call("whoami"), session)).status).toBe(200);
    expect((await rpc(two.token, call("whoami"), session)).status).toBe(404);
  });

  it("records a refused and an invalid call, and a failing log does not fail the call", async () => {
    const refused = door({ authorize: () => false });
    const { token } = await refused.tokens.issue("u1", { name: "a" });
    await refused.rpc(token, call("whoami"));
    await refused.rpc(token, call("whoami", { extra: 1 }));
    expect(refused.calls.map((c) => c.outcome)).toEqual(["denied", "invalid"]);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken = door({
      onCall: () => {
        throw new Error("log down");
      },
    });
    const other = await broken.tokens.issue("u1", { name: "a" });
    expect((await broken.rpc(other.token, call("whoami"))).status).toBe(200);
    expect(warn).toHaveBeenCalledWith('[superchat] onCall failed for "whoami": log down');
    warn.mockRestore();
  });
});
