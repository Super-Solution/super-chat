// Cards that refresh without the model (roadmap 5.2), for the /cards page.
//
// Three read tools stand in for a live backend, and one write tool shows the rule: a card can name it as its source,
// but the runner refuses it, so its card offers no Refresh. The runner is `AgentClient.invokeTool` with
// `origin: "card"`, the same call `CardSourceProvider` makes when it is given no `run`: presets with deny last, read
// tools only, rate-limited per card, nothing written to the conversation. This page has no conversation, so the client
// here exists only to run sources; its provider is never called.

import { AgentClient } from "@supersolutions/super-chat-client";
import {
  ContextBuilder,
  ToolRegistry,
  authorizeCardSource,
  createOpenAIProvider,
  type CardSource,
  type CardSourceRunner,
  type CardSpec,
  type ToolDefinition,
} from "@supersolutions/super-harness-core";

let tick = 0;
const wobble = (base: number, spread: number) => Math.round((base + (Math.sin(++tick * 1.7) + Math.cos(tick * 0.9)) * spread) * 10) / 10;

const object = { type: "object", properties: { team: { type: "string" } } } as const;

const supportStats: ToolDefinition = {
  name: "getSupportStats",
  description: "Open tickets, first response time and satisfaction for a support team.",
  inputSchema: object,
  side: "read",
  execute: () => ({
    items: [
      { label: "Open tickets", value: Math.round(wobble(48, 9)), format: "number", delta: wobble(-4, 6), deltaFormat: "percent" },
      { label: "First response", value: Math.round(wobble(1_260_000, 240_000)), format: "duration" },
      { label: "Satisfaction", value: wobble(92, 2.5), format: "percent" },
    ],
  }),
};

const minute = 60_000;
const latency: ToolDefinition = {
  name: "getLatency",
  description: "p50 and p95 request latency over the last 30 minutes.",
  inputSchema: { type: "object", properties: { service: { type: "string" } } },
  side: "read",
  execute: () => {
    const end = Date.now();
    const points = (base: number, spread: number) => Array.from({ length: 30 }, (_, i) => [end - (29 - i) * minute, Math.max(1, wobble(base, spread))] as [number, number]);
    return {
      series: [
        { name: "p50", type: "line", points: points(120, 18) },
        { name: "p95", type: "line", points: points(340, 60) },
      ],
    };
  },
};

const queue: ToolDefinition = {
  name: "getQueue",
  description: "The oldest open tickets.",
  inputSchema: object,
  side: "read",
  execute: () => ({
    rows: [
      { id: "T-2291", subject: "Invoice shows the wrong VAT number", age: Math.round(wobble(5_400_000, 600_000)) },
      { id: "T-2304", subject: "Cannot reset two-factor on a new phone", age: Math.round(wobble(3_100_000, 500_000)) },
      { id: "T-2310", subject: "Export stops at 10,000 rows", age: Math.round(wobble(1_900_000, 400_000)) },
    ],
  }),
};

const closeTickets: ToolDefinition = {
  name: "closeStaleTickets",
  description: "Close tickets with no reply in 30 days.",
  inputSchema: object,
  side: "write",
  execute: () => ({ closed: 12 }),
};

export const cardSourceTools = new ToolRegistry();
cardSourceTools.register(supportStats, ["observer"]).register(latency, ["observer"]).register(queue, ["observer"]).register(closeTickets, ["observer"]);

/** A client with no model behind it: the page refreshes cards, it never sends a turn. */
export const cardSourceClient = new AgentClient({
  provider: createOpenAIProvider({
    transport: {
      kind: "custom",
      credentialSafe: true,
      fetch: async () => {
        throw new Error("The /cards page never calls a model.");
      },
    },
    dialect: "responses",
  }),
  model: "none",
  contextBuilder: new ContextBuilder({ identity: "Card source demo", contextWindow: 32_000 }),
  tools: cardSourceTools,
  toolResolution: { presets: ["observer"] },
  mode: "sync",
});

/** A card's source, run by the client: `invokeTool(tool, input, { origin: "card", cardId })`. */
export const cardSourceRunner: CardSourceRunner = (source, { cardId, signal }) =>
  cardSourceClient.invokeTool(source.tool, source.input ?? {}, { origin: "card", cardId, ...(signal ? { signal } : {}) });

export const BOUND_STATS: CardSpec = {
  kind: "stats",
  title: "Support, right now",
  items: [
    { label: "Open tickets", value: 52, format: "number", delta: -3.1, deltaFormat: "percent" },
    { label: "First response", value: 1_320_000, format: "duration" },
    { label: "Satisfaction", value: 91.4, format: "percent" },
  ],
  source: { tool: "getSupportStats", input: { team: "billing" } },
};

const end = Date.UTC(2026, 11, 16, 9);
const seed = (base: number, spread: number) => Array.from({ length: 30 }, (_, i) => [end - (29 - i) * minute, base + Math.sin(i / 4) * spread] as [number, number]);

export const BOUND_CHART: CardSpec = {
  kind: "chart",
  title: "Checkout latency (ms)",
  variant: "series",
  xType: "time",
  series: [
    { name: "p50", type: "line", points: seed(118, 14) },
    { name: "p95", type: "line", points: seed(330, 40) },
  ],
  source: { tool: "getLatency", input: { service: "checkout" }, refresh: { everyMs: 15_000 } },
};

export const BOUND_TABLE: CardSpec = {
  kind: "table",
  title: "Oldest open tickets",
  columns: [
    { key: "id", label: "Ticket" },
    { key: "subject", label: "Subject" },
    { key: "age", label: "Waiting", format: "duration", align: "right" },
  ],
  rows: [
    { id: "T-2291", subject: "Invoice shows the wrong VAT number", age: 5_520_000 },
    { id: "T-2304", subject: "Cannot reset two-factor on a new phone", age: 3_000_000 },
    { id: "T-2310", subject: "Export stops at 10,000 rows", age: 1_860_000 },
  ],
  source: { tool: "getQueue", input: { team: "billing" } },
};

/** A layout of bound cards: each child refreshes on its own. */
export const BOUND_LAYOUT: CardSpec = {
  kind: "layout",
  title: "Billing support",
  arrange: "grid",
  columns: 2,
  children: [BOUND_STATS, BOUND_TABLE],
};

/** Names a write tool as its source. Accepted as a card, but never refreshed. */
export const REFUSED_SOURCE: CardSpec = {
  kind: "stats",
  title: "Stale tickets",
  items: [{ label: "No reply in 30 days", value: 12, format: "number" }],
  source: { tool: "closeStaleTickets" },
};

/** Asked before a card shows Refresh: the same gate the runner applies. */
export const cardSourceCheck = (source: CardSource) => {
  const verdict = authorizeCardSource(source, cardSourceTools, { presets: ["observer"] });
  return verdict.ok ? ({ ok: true } as const) : ({ ok: false, reason: verdict.reason } as const);
};
