// `invokeTool`: an app's own button runs a tool through the same gate as a model's call.

import { describe, expect, it, vi } from "vitest";
import {
  ContextBuilder,
  ToolRegistry,
  UI_ACTION_METADATA_KEY,
  createOpenAIProvider,
  defineAction,
  registerActions,
  type Card,
  type MeteringRecord,
  type Transport,
} from "@supersolutions/super-harness-core";
import { AgentClient } from "./client.js";

const transport: Transport = {
  kind: "custom",
  credentialSafe: true,
  fetch: async () => {
    throw new Error("No model call is expected here.");
  },
};

const simulate = defineAction<{ amount: number }>({
  name: "simulate",
  description: "Dry-run a transfer.",
  input: { type: "object", required: ["amount"], properties: { amount: { type: "number" } }, additionalProperties: false },
  side: "read",
  presets: ["observer"],
  run: (input) => ({ ok: true, amount: input.amount }),
});

function setup(execute = vi.fn((input: { amount: number }) => ({ output: { sent: input.amount } })), presets = ["observer", "executor"]) {
  const send = defineAction<{ amount: number }>({
    name: "send",
    description: "Send a transfer.",
    input: simulate.input,
    side: "confirm",
    presets: ["executor"],
    run: execute,
  });
  const tools = registerActions(new ToolRegistry(), [simulate, send]);
  const records: MeteringRecord[] = [];
  const client = new AgentClient({
    provider: createOpenAIProvider({ transport, dialect: "responses" }),
    model: "m",
    contextBuilder: new ContextBuilder({ identity: "test", contextWindow: 32_000 }),
    tools,
    toolResolution: { presets },
    mode: "sync",
    threadId: "t1",
    meter: { record: (r) => void records.push(r) },
  });
  return { client, execute, records };
}

describe("AgentClient.invokeTool", () => {
  it("runs a granted tool and records the press and its result in the thread", async () => {
    const { client, records } = setup();
    const outcome = await client.invokeTool("simulate", { amount: 5 }, { label: "Simulate" });
    expect(outcome).toEqual({ state: "done", output: { ok: true, amount: 5 } });
    const [press, turn] = client.store.get().messages;
    expect(press!.metadata?.[UI_ACTION_METADATA_KEY]).toEqual({ name: "simulate", label: "Simulate" });
    expect((turn!.metadata?.["turn"] as { origin?: string }).origin).toBe("ui");
    expect(turn!.parts.some((p) => p.type === "tool-result")).toBe(true);
    expect(records.at(-1)?.metadata).toMatchObject({ trigger: "ui-action", tool: "simulate" });
    expect(records.at(-1)?.metadata?.["surfaceId"]).toBeUndefined();
  });

  it("refuses a tool no enabled preset grants, and bad input, without touching the thread", async () => {
    const { client, execute } = setup(undefined, ["observer"]);
    expect(await client.invokeTool("send", { amount: 1 })).toMatchObject({ state: "refused" });
    expect(await client.invokeTool("simulate", { amount: "x" })).toMatchObject({ state: "refused", message: expect.stringMatching(/invalid input/) });
    expect(await client.invokeTool("nope", {})).toMatchObject({ state: "refused" });
    expect(execute).not.toHaveBeenCalled();
    expect(client.store.get().messages).toHaveLength(0);
  });

  it("holds a confirm tool behind the same approval card, and a decline runs nothing", async () => {
    const { client, execute } = setup();
    const running = client.invokeTool("send", { amount: 7 });
    await vi.waitFor(() => expect(client.pendingCard()).toBeDefined());
    const card = client.pendingCard() as Card;
    expect(card.spec.kind).toBe("confirm");
    client.respond({ cardId: card.id, callId: card.callId, kind: "confirm", type: "cancel", at: 0 });
    expect(await running).toMatchObject({ state: "cancelled", failure: "denied" });
    expect(execute).not.toHaveBeenCalled();

    const again = client.invokeTool("send", { amount: 7 });
    await vi.waitFor(() => expect(client.pendingCard()).toBeDefined());
    const next = client.pendingCard() as Card;
    client.respond({ cardId: next.id, callId: next.callId, kind: "confirm", type: "confirm", value: { confirmed: true }, at: 0 });
    expect(await again).toEqual({ state: "done", output: { sent: 7 } });
    expect(execute).toHaveBeenCalledOnce();
  });

  it("refuses while a turn is running", async () => {
    const { client } = setup();
    const running = client.invokeTool("send", { amount: 1 });
    await vi.waitFor(() => expect(client.pendingCard()).toBeDefined());
    expect(await client.invokeTool("simulate", { amount: 1 })).toMatchObject({ state: "refused", message: expect.stringMatching(/busy/) });
    const card = client.pendingCard() as Card;
    client.respond({ cardId: card.id, callId: card.callId, kind: "confirm", type: "cancel", at: 0 });
    await running;
  });

  it("reports a tool that failed", async () => {
    const { client } = setup(vi.fn(() => {
      throw new Error("Insufficient funds.");
    }));
    const running = client.invokeTool("send", { amount: 1 });
    await vi.waitFor(() => expect(client.pendingCard()).toBeDefined());
    const card = client.pendingCard() as Card;
    client.respond({ cardId: card.id, callId: card.callId, kind: "confirm", type: "confirm", value: { confirmed: true }, at: 0 });
    expect(await running).toMatchObject({ state: "failed", failure: "execution-error", message: "Insufficient funds." });
  });
});

describe("AgentClient.invokeTool with origin: \"card\"", () => {
  it("runs a granted read tool and returns its fields, without touching the thread or the meter", async () => {
    const { client, records } = setup();
    const outcome = await client.invokeTool("simulate", { amount: 3 }, { origin: "card", cardId: "card_1" });
    expect(outcome).toEqual({ state: "done", output: { ok: true, amount: 3 } });
    expect(client.store.get().messages).toHaveLength(0);
    expect(client.store.get().status).toBe("idle");
    expect(records).toHaveLength(0);
  });

  it("refuses a tool that is not a read, even one the presets grant, and runs nothing", async () => {
    const { client, execute } = setup();
    expect(await client.invokeTool("send", { amount: 1 }, { origin: "card", cardId: "card_1" })).toMatchObject({
      state: "refused",
      failure: "not-permitted",
      message: expect.stringMatching(/cannot refresh/),
    });
    expect(await client.invokeTool("simulate", { amount: "x" }, { origin: "card", cardId: "card_1" })).toMatchObject({ state: "refused" });
    expect(execute).not.toHaveBeenCalled();
    expect(client.pendingCard()).toBeUndefined();
    expect(client.store.get().messages).toHaveLength(0);
  });

  it("reads the presets at each refresh, and limits each card to one refresh at a time and per second", async () => {
    const { client } = setup(undefined, ["executor"]);
    expect(await client.invokeTool("simulate", { amount: 1 }, { origin: "card", cardId: "a" })).toMatchObject({ state: "refused" });
    client.configure({ toolResolution: { presets: ["observer"] } });
    const [first, second] = await Promise.all([
      client.invokeTool("simulate", { amount: 1 }, { origin: "card", cardId: "b" }),
      client.invokeTool("simulate", { amount: 1 }, { origin: "card", cardId: "b" }),
    ]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ state: "done" });
    expect(await client.invokeTool("simulate", { amount: 1 }, { origin: "card", cardId: "b" })).toMatchObject({ state: "refused", failure: "rate-limited" });
    expect(await client.invokeTool("simulate", { amount: 1 }, { origin: "card", cardId: "c" })).toMatchObject({ state: "done" });
  });

  it("may run while a turn is in progress", async () => {
    const { client } = setup();
    const running = client.invokeTool("send", { amount: 1 });
    await vi.waitFor(() => expect(client.pendingCard()).toBeDefined());
    expect(await client.invokeTool("simulate", { amount: 2 }, { origin: "card", cardId: "card_1" })).toMatchObject({ state: "done" });
    const card = client.pendingCard() as Card;
    client.respond({ cardId: card.id, callId: card.callId, kind: "confirm", type: "cancel", at: 0 });
    await running;
  });
});
