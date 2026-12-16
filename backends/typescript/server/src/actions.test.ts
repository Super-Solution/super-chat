import { describe, expect, it, vi } from "vitest";
import { ToolRegistry, defineAction, type ToolDefinition } from "@supersolutions/super-chat-core";
import { createActionHandler, exposedTools } from "./actions.js";

const transfer = vi.fn((input: { amount: number }) => ({ output: { sent: input.amount }, card: { kind: "stats", items: [{ label: "Sent", value: input.amount }] } }));

const quote = defineAction<{ amount: number }>({
  name: "quote",
  description: "Quote a transfer. Changes nothing.",
  input: { type: "object", required: ["amount"], properties: { amount: { type: "number", minimum: 1 } }, additionalProperties: false },
  side: "read",
  presets: ["observer"],
  run: (input) => ({ fee: input.amount / 100 }),
});
const send = defineAction<{ amount: number }>({
  name: "send",
  description: "Send a transfer.",
  input: quote.input,
  side: "confirm",
  presets: ["executor"],
  approval: (input) => ({ title: "Send it?", summary: [{ label: "Amount", value: String(input.amount) }] }),
  run: transfer,
});
const hidden = defineAction({ name: "hidden", description: "Skill-gated.", input: { type: "object" }, run: () => 1 });
const broken = defineAction({ name: "broken", description: "Fails.", input: { type: "object" }, side: "read", presets: ["observer"], run: () => { throw new Error("Upstream is down."); } });

const post = (path: string, body?: unknown, init: RequestInit = {}) =>
  new Request(`http://app.local${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body), ...init });

describe("createActionHandler", () => {
  // Allows every caller, confirms nothing: what a session check that passed looks like.
  const handler = createActionHandler({ actions: [quote, send, hidden, broken], presets: ["observer", "executor"], authorize: () => true });

  it("runs a read action and returns its output", async () => {
    const res = await handler(post("/actions/quote", { amount: 200 }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, output: { fee: 2 } });
  });

  it("lists exactly what the presets grant", async () => {
    const res = await handler(new Request("http://app.local/actions"));
    const body = (await res.json()) as { actions: { name: string; side: string }[] };
    expect(body.actions.map((a) => `${a.name}:${a.side}`)).toEqual(["broken:read", "quote:read", "send:confirm"]);
  });

  it("validates before anything runs", async () => {
    const res = await handler(post("/actions/quote", { amount: 0 }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_input", message: expect.stringMatching(/at least 1/) });
    expect((await handler(post("/actions/quote", [1]))).status).toBe(400);
    expect((await handler(post("/actions/quote", undefined, { body: "{nope" }))).status).toBe(400);
  });

  it("hides what no enabled preset grants, and refuses other methods", async () => {
    expect((await handler(post("/actions/hidden", {}))).status).toBe(404);
    expect((await handler(post("/actions/missing", {}))).status).toBe(404);
    expect((await handler(post("/elsewhere", {}))).status).toBe(404);
    expect((await handler(new Request("http://app.local/actions/quote"))).status).toBe(405);
    const observerOnly = createActionHandler({ actions: [quote, send], presets: ["observer"] });
    expect((await observerOnly(post("/actions/send", { amount: 5 }))).status).toBe(404);
  });

  it("answers 409 needs_confirmation for a confirm action until authorize confirms it", async () => {
    transfer.mockClear();
    const res = await handler(post("/actions/send", { amount: 5 }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; approval: { kind: string; title: string } };
    expect(body).toMatchObject({ error: "needs_confirmation", approval: { kind: "confirm", title: "Send it?" } });
    expect(transfer).not.toHaveBeenCalled();

    const confirming = createActionHandler({
      actions: [send],
      presets: ["executor"],
      authorize: (req) => (req?.headers.get("x-confirmed") === "yes" ? { confirmed: true } : true),
    });
    const ok = await confirming(post("/actions/send", { amount: 5 }, { headers: { "x-confirmed": "yes" } }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, output: { sent: 5 }, card: { kind: "stats", items: [{ label: "Sent", value: 5 }] } });
    expect(transfer).toHaveBeenCalledOnce();
  });

  it("lets authorize refuse, answer with its own response, and pass vars", async () => {
    const seen = vi.fn();
    const withVars = defineAction({ name: "who", description: "Who.", input: { type: "object" }, side: "read", presets: ["observer"], run: (_i, ctx) => ctx.vars["user"] });
    const guarded = createActionHandler({
      actions: [quote, withVars],
      presets: ["observer"],
      vars: { user: "default" },
      authorize: (req, call) => {
        seen(call);
        if (req?.headers.get("authorization") === "Bearer bad") return false;
        if (!req?.headers.get("authorization")) return new Response("login first", { status: 401 });
        return { vars: { user: "u1" } };
      },
    });
    expect((await guarded(post("/actions/quote", { amount: 2 }))).status).toBe(401);
    expect((await guarded(post("/actions/quote", { amount: 2 }, { headers: { authorization: "Bearer bad" } }))).status).toBe(403);
    const res = await guarded(post("/actions/who", {}, { headers: { authorization: "Bearer ok" } }));
    expect(await res.json()).toEqual({ ok: true, output: "u1" });
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ name: "quote", side: "read", via: "http", input: { amount: 2 } }));
  });

  it("reports a failed action as a 500 with the error, and a body over the limit as 413", async () => {
    const res = await handler(post("/actions/broken", {}));
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ ok: false, error: "Upstream is down.", failure: "execution-error" });
    const small = createActionHandler({ actions: [quote], presets: ["observer"], maxBodyBytes: 8 });
    expect((await small(post("/actions/quote", { amount: 123456789 }))).status).toBe(413);
  });

  it("requires authorize when anything exposed is not a read, and not for read-only exposure", async () => {
    expect(() => createActionHandler({ actions: [quote, send], presets: ["observer", "executor"] })).toThrow(/createActionHandler needs `authorize`.*"send" \(confirm\)/);
    const write = defineAction({ name: "note", description: "Write a note.", input: { type: "object" }, side: "write", presets: ["executor"], run: () => 1 });
    expect(() => createActionHandler({ actions: [write], presets: ["executor"] })).toThrow(/"note" \(write\)/);
    // Not exposed (no enabled preset grants it), so not a reason to throw.
    expect(() => createActionHandler({ actions: [quote, send], presets: ["observer"] })).not.toThrow();
    expect(() => createActionHandler({ actions: [send], presets: ["executor"], authorize: () => true })).not.toThrow();
  });

  it("refuses a non-read tool a registry gained after construction when there is no authorize", async () => {
    const registry = new ToolRegistry();
    const open = createActionHandler({ registry, presets: ["executor"] });
    const run = vi.fn(() => "done");
    registry.register({ name: "late", description: "Added later.", inputSchema: { type: "object" }, side: "write", execute: run }, ["executor"]);
    const res = await open(post("/actions/late", {}));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "forbidden" });
    expect(run).not.toHaveBeenCalled();
  });

  it("honours a base path", async () => {
    const mounted = createActionHandler({ actions: [quote], presets: ["observer"], basePath: "/api/actions/" });
    expect((await mounted(post("/api/actions/quote", { amount: 100 }))).status).toBe(200);
  });
});

describe("exposedTools", () => {
  it("merges a host registry with actions without touching it, and drops host-executed and conversation tools", () => {
    const registry = new ToolRegistry();
    const hostOnly: ToolDefinition = { name: "openWallet", description: "Host runs this.", inputSchema: { type: "object" } };
    const local: ToolDefinition = { name: "ping", description: "Ping.", inputSchema: { type: "object" }, execute: () => "pong" };
    const visualize: ToolDefinition = { name: "visualize", description: "Card.", inputSchema: { type: "object" }, execute: () => 1 };
    registry.registerAll([hostOnly, local, visualize], ["observer"]);
    const names = exposedTools({ registry, actions: [quote], presets: ["observer"], deny: ["ping"] }).map((t) => t.name);
    expect(names).toEqual(["quote"]);
    expect(registry.has("quote")).toBe(false);
  });
});
