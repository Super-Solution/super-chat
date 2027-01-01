// Each experience's script, run through a real AgentClient: the OpenAI
// Responses adapter, runAgent, the tool registry, the card registry and the
// context builder. Only the network is scripted. What these assert is what the
// pages render and the Inspect drawer reports.

import { describe, expect, it } from "vitest";
import { createMemoryMemoryStore, type Card, type DocumentQuoteRef } from "@supersolutions/super-harness-core";
import type { AgentClient } from "@supersolutions/super-chat-client";
import { createCounselAgent, CONTRACT, CONTRACT_FINDINGS, LEGAL_PROMPT } from "./legal";
import { CHECK_INS, MILO_MOMENT_CARD, createMiloAgent } from "./companion";
import { AGENT_ACTIONS, SUPWALLET_ACTION_CARD, SUPWALLET_ACTION_KIND, createSupWalletAgent, proposalSpec, type SupWalletActionSpec } from "./defi";
import { cardsOfMessage, inspectRun, toolOutputs, turnBlocks } from "./inspect";

const FAST = { latencyMs: 0, argPaceMs: 0 };

const lastAssistant = (client: AgentClient) => client.store.get().messages.filter((m) => m.role === "assistant").at(-1)!;
const assistantText = (client: AgentClient) =>
  lastAssistant(client).parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");

async function until(client: AgentClient, status: string, ms = 5_000): Promise<void> {
  const started = Date.now();
  while (client.store.get().status !== status) {
    if (Date.now() - started > ms) throw new Error(`Timed out waiting for ${status}; status is ${client.store.get().status}.`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("Counsel runs its review through the agent", () => {
  it("reads, traces and cites the contract, and meters every provider call", async () => {
    const agent = createCounselAgent({ ...FAST, timing: { readMs: 0, traceMs: 0 } });
    await agent.client.send(LEGAL_PROMPT);
    const s = agent.client.store.get();

    expect(s.status).toBe("done");
    const inspection = inspectRun(s.run, agent.meter.list());
    expect(inspection.skills).toEqual(["contract-review"]);
    expect(inspection.toolsCalled).toEqual(["readContract", "flagClauses", "visualize"]);
    expect(inspection.toolsExposed).toEqual(expect.arrayContaining(["readContract", "flagClauses", "explainClause", "visualize"]));
    expect(inspection.cards).toEqual(["citations"]);

    // The findings the page shows come from the tool result, not from the page.
    const [flagged] = toolOutputs<{ findings: typeof CONTRACT_FINDINGS }>("flagClauses", s.messages);
    expect(flagged!.findings.map((f) => f.section)).toEqual(["§ 10.1", "§ 8.2", "§ 13.3"]);

    // The citations card is built from that output, and validated by the registry on the way.
    const cards = cardsOfMessage(lastAssistant(agent.client));
    const citations = cards[0]!.spec as { kind: string; items: { id: string; locator: string }[] };
    expect(citations.items.map((i) => i.id)).toEqual(["liability", "indemnity", "renewal"]);
    expect(agent.cards.validate(citations).ok).toBe(true);

    // One step record per provider call, one run record, all with the transport's reported usage.
    const records = agent.meter.list();
    const steps = records.filter((r) => r.scope === "step");
    expect(steps).toHaveLength(agent.modelCalls());
    expect(steps).toHaveLength(4);
    expect(records.filter((r) => r.scope === "run")).toHaveLength(1);
    expect(records.every((r) => r.provider === "demo" && r.requestedModel === "gpt-5.2" && r.metadata?.["experience"] === "legal")).toBe(true);
    expect(inspection.providerCalls).toBe(4);
    expect(inspection.steps).toBe(4);
    expect(inspection.inputTokens).toBeGreaterThan(0);
    expect(inspection.outputTokens).toBeGreaterThan(0);
    expect(inspection.usageSource).toBe("provider");
    expect(inspection.durationMs).not.toBeNull();
    // The request grows with each step's tool results, and so does what is metered for it.
    const inputs = steps.map((r) => r.usage.inputTokens ?? 0);
    expect(inputs).toEqual([...inputs].sort((a, b) => a - b));
    expect(new Set(inputs).size).toBe(inputs.length);

    expect(assistantText(agent.client)).toContain("3 findings, 2 of them high");
  });

  it("answers a quoted passage by looking the clause up", async () => {
    const agent = createCounselAgent({ ...FAST, timing: { readMs: 0, traceMs: 0 } });
    const quote: DocumentQuoteRef = {
      docId: CONTRACT.docId,
      title: CONTRACT.title,
      revision: CONTRACT.revision,
      blocks: [3, 3],
      start: 0,
      end: 60,
      text: CONTRACT_FINDINGS[0]!.current.slice(0, 60),
    };
    await agent.client.send("Can we live with this?", { quotes: [quote] });
    const s = agent.client.store.get();
    expect(inspectRun(s.run, agent.meter.list()).toolsCalled).toEqual(["explainClause"]);
    expect(toolOutputs<{ clause: string; flagged: boolean }>("explainClause", s.messages)[0]).toMatchObject({ clause: "10.1", flagged: true });
    expect(assistantText(agent.client)).toContain("§ 10.1");
  });
});

describe("Milo checks in through memory and a registered card", () => {
  it("recalls, remembers and offers the moment that fits", async () => {
    const memory = createMemoryMemoryStore();
    const agent = createMiloAgent({ ...FAST, memory, timing: { recallMs: 0 } });
    await agent.client.send(CHECK_INS.find((c) => c.id === "quiet")!.prompt);
    const s = agent.client.store.get();

    const inspection = inspectRun(s.run, agent.meter.list());
    expect(inspection.skills).toEqual(["supportive-companion"]);
    expect(inspection.toolsCalled).toEqual(["recallMemory", "remember", "visualize"]);
    expect(inspection.cards).toEqual(["milo-moment"]);
    expect(toolOutputs<{ memories: unknown[] }>("recallMemory", s.messages)[0]!.memories.length).toBeGreaterThan(0);
    expect((await memory.list()).map((m) => m.key)).toContain("last-check-in");
    // The memory layer is part of the context the model was sent.
    expect(s.run.trace?.entries.some((e) => /memory/i.test(e.id) && e.status === "included")).toBe(true);

    // The reply is the visualize step's lead text, so it reads before the card.
    const blocks = turnBlocks(lastAssistant(agent.client).parts, cardsOfMessage(lastAssistant(agent.client)));
    expect(blocks.map((b) => b.type)).toEqual(["text", "card", "text"]);
    expect((blocks[1] as { card: Card }).card.spec).toMatchObject({ kind: "milo-moment", variant: "breath" });
  });

  it("refuses a moment the schema does not allow", () => {
    expect(MILO_MOMENT_CARD.validate({ kind: "milo-moment", variant: "confetti", title: "x", body: "y" }).ok).toBe(false);
    expect(MILO_MOMENT_CARD.validate({ kind: "milo-moment", variant: "breath", title: "x", body: "y", note: 4 })).toMatchObject({ ok: false });
    expect(MILO_MOMENT_CARD.validate({ kind: "milo-moment", variant: "keepsake", title: "For later", body: "That matters." }).ok).toBe(true);
  });
});

describe("SupWallet's action card", () => {
  const timing = { readMs: 0, simulateMs: 0, executeMs: 0 };

  it("validates, with the schema's types enforced by defineCardKind", () => {
    const good = proposalSpec("compose", { policyBefore: "29.4%", policyAfter: "17.6%" });
    expect(SUPWALLET_ACTION_CARD.interactive).toBe(true);
    expect(SUPWALLET_ACTION_CARD.validate(good)).toEqual({ ok: true });
    expect(SUPWALLET_ACTION_CARD.validate({ ...good, action: "bridge" }).ok).toBe(false);
    expect(SUPWALLET_ACTION_CARD.validate({ ...good, status: "settled" })).toMatchObject({ ok: false, error: "A settled supwallet-action needs its digest." });
    expect(SUPWALLET_ACTION_CARD.validate({ ...good, lifecycle: ["Plan", 2] })).toMatchObject({ ok: false, error: "supwallet-action.lifecycle[1] must be a string (got number)." });
  });

  it("suspends the run until the person confirms, then settles the same card", async () => {
    const agent = createSupWalletAgent({ ...FAST, timing });
    const done = agent.client.send(AGENT_ACTIONS.scallop.intent);
    await until(agent.client, "awaiting-user");

    const pending = agent.client.pendingCard()!;
    const proposal = pending.spec as SupWalletActionSpec;
    expect(proposal).toMatchObject({ kind: SUPWALLET_ACTION_KIND, action: "scallop", status: "proposed", policyBefore: "Idle", policyAfter: "Supplied" });
    // Nothing has executed while the question is open.
    expect(agent.client.store.get().run.parts.some((p) => p.type === "tool-call" && p.name === "executeAgentAction")).toBe(false);

    agent.client.respond({ cardId: pending.id, callId: pending.callId, kind: SUPWALLET_ACTION_KIND, type: "confirm", value: { confirmed: true, cardId: pending.id }, at: Date.now() });
    await done;

    const s = agent.client.store.get();
    expect(s.status).toBe("done");
    // The answer became visualize's tool result, and the execution tool replaced the card in place.
    const [answer] = toolOutputs<{ response: unknown }>("visualize", s.messages);
    expect(answer!.response).toEqual({ confirmed: true, cardId: pending.id });
    const [executed] = toolOutputs<{ status: string; digest: string }>("executeAgentAction", s.messages);
    expect(executed!.status).toBe("settled");
    const cards = cardsOfMessage(lastAssistant(agent.client));
    expect(cards).toHaveLength(1);
    expect(cards[0]!.id).toBe(pending.id);
    expect(cards[0]!.spec).toMatchObject({ status: "settled", digest: executed!.digest });
    expect(agent.cards.validate(cards[0]!.spec).ok).toBe(true);

    const inspection = inspectRun(s.run, agent.meter.list());
    expect(inspection.toolsCalled).toEqual(["getPositions", "simulateAgentAction", "visualize", "executeAgentAction"]);
    expect(inspection.cards).toEqual([SUPWALLET_ACTION_KIND]);
    expect(inspection.providerCalls).toBe(5);
  });

  it("runs nothing when the person says no", async () => {
    const agent = createSupWalletAgent({ ...FAST, timing });
    const done = agent.client.send(AGENT_ACTIONS.bluefinPerp.intent);
    await until(agent.client, "awaiting-user");
    const pending = agent.client.pendingCard()!;
    agent.client.respond({ cardId: pending.id, callId: pending.callId, kind: SUPWALLET_ACTION_KIND, type: "cancel", at: Date.now() });
    await done;

    const s = agent.client.store.get();
    expect(inspectRun(s.run, agent.meter.list()).toolsCalled).not.toContain("executeAgentAction");
    expect(cardsOfMessage(lastAssistant(agent.client))[0]).toMatchObject({ action: { type: "cancel" }, spec: { status: "proposed" } });
    expect(assistantText(agent.client)).toContain("Nothing was submitted");
  });
});
