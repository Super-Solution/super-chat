// SupWallet: a policy agent that proposes a portfolio action and waits for a yes.
//
// The proposal is a registered card kind, `supwallet-action`, made with
// `defineCardKind` and marked interactive: `visualize` suspends the run on it,
// the person's answer becomes the tool result, and only a confirm leads the
// script to `executeAgentAction`. That tool replaces the same card (its id
// comes back in the answer) with the settled version. Positions, simulation
// and settlement are synthetic: nothing here signs or sends anything.

import { defineAction, defineCardKind, type Skill, type ToolDefinition } from "@supersolutions/super-harness-core";
import type { DemoScript, DemoStep } from "../demo-transport";
import { createExperienceAgent, wait, type ExperienceAgent, type ExperienceAgentOptions } from "./agent";

export type AgentActionKind = "compose" | "scallop" | "bluefinPerp";

export const SUPWALLET_ACTION_KIND = "supwallet-action";

export type SupWalletActionSpec = {
  kind: typeof SUPWALLET_ACTION_KIND;
  action: AgentActionKind;
  title: string;
  summary: string;
  fromLabel: string;
  fromValue: string;
  toLabel: string;
  toValue: string;
  policyLabel: string;
  policyBefore: string;
  policyAfter: string;
  policyLimit: string;
  /** Lifecycle shown while the action executes, e.g. Plan → Quote → Build → Submit → Confirm. */
  lifecycle: string[];
  /** `proposed` asks for a decision; `settled` is the receipt the execution tool writes over it. */
  status: "proposed" | "settled";
  /** Synthetic transaction reference, present once settled. */
  digest?: string;
};

const ACTIONS: readonly AgentActionKind[] = ["compose", "scallop", "bluefinPerp"];

export const SUPWALLET_ACTION_CARD = defineCardKind({
  kind: SUPWALLET_ACTION_KIND,
  summary: "A proposed portfolio action the person must approve before it runs; shows the amounts, the policy check and, once run, the receipt.",
  interactive: true,
  schema: {
    type: "object",
    required: ["action", "title", "summary", "fromLabel", "fromValue", "toLabel", "toValue", "policyLabel", "policyBefore", "policyAfter", "policyLimit", "lifecycle", "status"],
    properties: {
      action: { type: "string", enum: [...ACTIONS] },
      title: { type: "string" },
      summary: { type: "string" },
      fromLabel: { type: "string" },
      fromValue: { type: "string" },
      toLabel: { type: "string" },
      toValue: { type: "string" },
      policyLabel: { type: "string" },
      policyBefore: { type: "string" },
      policyAfter: { type: "string" },
      policyLimit: { type: "string" },
      lifecycle: { type: "array", items: { type: "string" } },
      status: { type: "string", enum: ["proposed", "settled"] },
      digest: { type: "string" },
    },
    additionalProperties: false,
  },
  validate(spec) {
    const s = spec as Partial<SupWalletActionSpec> | null;
    if (!s || typeof s !== "object") return { ok: false, error: "supwallet-action spec must be an object." };
    if (!ACTIONS.includes(s.action as AgentActionKind)) {
      return { ok: false, error: `supwallet-action.action must be one of ${ACTIONS.join(", ")}.`, expected: `action: ${ACTIONS.map((a) => `"${a}"`).join(" | ")}` };
    }
    for (const field of ["title", "fromValue", "toValue", "policyAfter", "policyLimit"] as const) {
      if (typeof s[field] !== "string" || !s[field]!.trim()) return { ok: false, error: `supwallet-action.${field} is required.` };
    }
    if (!Array.isArray(s.lifecycle) || s.lifecycle.length < 2) return { ok: false, error: "supwallet-action.lifecycle needs at least two steps." };
    if (s.status !== "proposed" && s.status !== "settled") return { ok: false, error: 'supwallet-action.status must be "proposed" or "settled".' };
    if (s.status === "settled" && !s.digest) return { ok: false, error: "A settled supwallet-action needs its digest." };
    return { ok: true };
  },
});

type Scenario = Omit<SupWalletActionSpec, "kind" | "status" | "digest" | "policyBefore" | "policyAfter"> & {
  menu: string;
  intent: string;
};

export const AGENT_ACTIONS: Record<AgentActionKind, Scenario> = {
  compose: {
    action: "compose",
    menu: "Compose · rebalance",
    intent: "Bring volatile exposure back under the 25% policy limit.",
    title: "Rebalance volatile exposure",
    summary: "Sell ETH, then supply part of the USDC to the approved lending pool.",
    fromLabel: "From", fromValue: "14.20 ETH", toLabel: "Receive at least", toValue: "48,972 USDC",
    policyLabel: "Volatile exposure", policyLimit: "Limit 25%",
    lifecycle: ["Plan", "Quote", "Build", "Submit", "Confirm"],
  },
  scallop: {
    action: "scallop",
    menu: "Scallop · lend",
    intent: "Put 500 USDC to work without leaving the approved lending policy.",
    title: "Lend USDC on Scallop",
    summary: "Supply 500 USDC to the Scallop lending pool and return the receipt to the vault.",
    fromLabel: "Asset", fromValue: "500 USDC", toLabel: "Destination", toValue: "Scallop pool",
    policyLabel: "Position state", policyLimit: "Approved venue",
    lifecycle: ["Plan", "Build", "Submit", "Confirm"],
  },
  bluefinPerp: {
    action: "bluefinPerp",
    menu: "Bluefin · perp",
    intent: "Open a 5× SUI-PERP long with 250 USDC of isolated margin.",
    title: "Open SUI-PERP long",
    summary: "Use isolated margin and cap the position at the requested 5× leverage.",
    fromLabel: "Margin", fromValue: "250 USDC", toLabel: "Exposure", toValue: "1,250 USDC",
    policyLabel: "Leverage", policyLimit: "Isolated",
    lifecycle: ["Plan", "Place", "Confirm"],
  },
};

/** Which action a message asks for. Word matching, because the transport is a script. */
export function actionOf(text: string): AgentActionKind {
  if (/scallop|lend|supply 500|500 usdc/i.test(text)) return "scallop";
  if (/perp|bluefin|long|short|leverage|5×|5x/i.test(text)) return "bluefinPerp";
  return "compose";
}

const POSITIONS = {
  totalUsd: 166_420,
  holdings: [
    { asset: "ETH", amount: 14.2, usd: 48_960 },
    { asset: "USDC", amount: 112_300, usd: 112_300 },
    { asset: "SUI", amount: 1_420, usd: 5_160 },
  ],
  policy: { volatileLimitPct: 25, venues: ["Scallop", "Bluefin Pro"], maxLeverage: 5 },
};

/** What the simulation reports per action: the policy figure before and after. */
const SIMULATION: Record<AgentActionKind, { before: string; after: string; passes: boolean }> = {
  compose: { before: "29.4%", after: "17.6%", passes: true },
  scallop: { before: "Idle", after: "Supplied", passes: true },
  bluefinPerp: { before: "1×", after: "5×", passes: true },
};

export type SimulationOutput = { action: AgentActionKind; policyBefore: string; policyAfter: string; passes: boolean; gasSponsored: true };
export type ExecutionOutput = { action: AgentActionKind; status: "settled"; digest: string; steps: string[] };

/** The proposal card for an action, from the simulation's figures. */
export function proposalSpec(action: AgentActionKind, sim: Pick<SimulationOutput, "policyBefore" | "policyAfter">): SupWalletActionSpec {
  const { menu: _menu, intent: _intent, ...card } = AGENT_ACTIONS[action];
  return { kind: SUPWALLET_ACTION_KIND, ...card, policyBefore: sim.policyBefore, policyAfter: sim.policyAfter, status: "proposed" };
}

/** A stable, obviously synthetic reference for a settled action. */
function syntheticDigest(seed: string): string {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619) >>> 0;
  const hex = h.toString(16).padStart(8, "0");
  return `mock_${hex.slice(0, 4)}…${hex.slice(4)}`;
}

export type DefiTiming = { readMs: number; simulateMs: number; executeMs: number };

const DEFAULT_TIMING: DefiTiming = { readMs: 700, simulateMs: 900, executeMs: 2600 };

/**
 * SupWallet's actions, defined once. The chat agent registers them as tools
 * (`createDefiTools`), and `/api/supwallet/mcp` and `/api/supwallet/actions`
 * expose the same definitions over MCP and HTTP, gated by the same presets:
 * the two reads are `observer`, the execution is `executor` and `confirm`.
 */
export function createSupWalletActions(timing: DefiTiming = DEFAULT_TIMING) {
  const getPositions = defineAction<Record<string, never>>({
    name: "getPositions",
    side: "read",
    presets: ["observer"],
    description: "Read the vault's synthetic positions and its execution policy.",
    input: { type: "object", properties: {}, additionalProperties: false },
    loading: { kind: "generic", label: "Reading positions and policy" },
    display: { label: () => "Read positions and policy" },
    async run(_input, ctx) {
      await wait(timing.readMs, ctx.signal);
      return POSITIONS;
    },
  });

  const simulateAgentAction = defineAction<{ action: AgentActionKind }>({
    name: "simulateAgentAction",
    side: "read",
    presets: ["observer"],
    description: "Dry-run a portfolio action against the vault policy. Changes nothing.",
    input: {
      type: "object",
      required: ["action"],
      properties: { action: { type: "string", enum: [...ACTIONS] } },
      additionalProperties: false,
    },
    loading: { kind: "generic", label: "Simulating against policy" },
    display: { label: (i) => `Simulate ${AGENT_ACTIONS[(i as { action: AgentActionKind }).action]?.title ?? "action"}` },
    async run({ action }, ctx) {
      await wait(timing.simulateMs, ctx.signal);
      const sim = SIMULATION[action];
      const out: SimulationOutput = { action, policyBefore: sim.before, policyAfter: sim.after, passes: sim.passes, gasSponsored: true };
      return out;
    },
  });

  const executeAgentAction = defineAction<{ action: AgentActionKind; proposalCardId?: string; policyBefore?: string; policyAfter?: string }>({
    name: "executeAgentAction",
    side: "confirm",
    presets: ["executor"],
    description:
      "Run a portfolio action after the person approves it. In the app, pass the id of the supwallet-action card they confirmed; its receipt replaces that card.",
    input: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: [...ACTIONS] },
        proposalCardId: { type: "string" },
        policyBefore: { type: "string" },
        policyAfter: { type: "string" },
      },
      additionalProperties: false,
    },
    approval: ({ action }) => {
      const scenario = AGENT_ACTIONS[action];
      if (!scenario) return undefined;
      return {
        title: `${scenario.title}?`,
        description: `${scenario.summary} Simulated: nothing is signed and no funds move.`,
        summary: [
          { label: scenario.fromLabel, value: scenario.fromValue },
          { label: scenario.toLabel, value: scenario.toValue },
          { label: scenario.policyLabel, value: `${SIMULATION[action].before} → ${SIMULATION[action].after}` },
        ],
        confirmLabel: "Run it",
        danger: true,
      };
    },
    loading: { kind: "generic", label: "Executing with agent authority" },
    display: { label: () => "Execute the approved action", summary: (o) => String((o as { digest?: string }).digest ?? "") },
    async run({ action, proposalCardId, policyBefore, policyAfter }, ctx) {
      await wait(timing.executeMs, ctx.signal);
      const sim = SIMULATION[action];
      const digest = syntheticDigest(`${proposalCardId ?? "direct"}:${action}`);
      const settled: SupWalletActionSpec = {
        ...proposalSpec(action, { policyBefore: policyBefore ?? sim.before, policyAfter: policyAfter ?? sim.after }),
        status: "settled",
        digest,
      };
      const output: ExecutionOutput = { action, status: "settled", digest, steps: settled.lifecycle };
      // `cardId` replaces the proposal in place: one card, from question to receipt.
      return { output, card: settled, ...(proposalCardId ? { cardId: proposalCardId } : {}) };
    },
  });

  return { getPositions, simulateAgentAction, executeAgentAction };
}

/** The SupWallet actions as a list, for `registerActions`, `createMcpServer` and `createActionHandler`. */
export function supWalletActions(timing?: DefiTiming) {
  const { getPositions, simulateAgentAction, executeAgentAction } = createSupWalletActions(timing);
  return [getPositions, simulateAgentAction, executeAgentAction] as const;
}

/**
 * The chat agent's tools: the same definitions. One deliberate difference: in the
 * chat, the person approves on the `supwallet-action` card before the script calls
 * `executeAgentAction`, so the tool runs as `write` here rather than asking a second
 * time. Everywhere else (MCP, HTTP, `useAction`) it keeps `confirm`.
 */
export function createDefiTools(timing: DefiTiming = DEFAULT_TIMING): ToolDefinition[] {
  const { getPositions, simulateAgentAction, executeAgentAction } = createSupWalletActions(timing);
  const execute = executeAgentAction.toTool();
  // Without the card's approval there is no approval at all, so the chat tool insists on the card's id.
  const inChat: ToolDefinition = {
    ...execute,
    side: "write",
    description:
      "Run a proposed action the person has confirmed on its supwallet-action card. Pass the card's id from their answer; the card is replaced by its receipt. Never call it without that confirmation.",
    inputSchema: { ...execute.inputSchema, required: ["action", "proposalCardId"] },
    execute: (input, ctx) =>
      typeof (input as { proposalCardId?: unknown } | null)?.proposalCardId === "string"
        ? execute.execute!(input, ctx)
        : { output: { error: "`action` and the confirmed card's `proposalCardId` are required." }, failure: "invalid-input" as const },
  };
  return [getPositions.toTool(), simulateAgentAction.toTool(), inChat];
}

export const DEFI_SKILL: Skill = {
  id: "portfolio-operations",
  name: "Portfolio operations",
  description: "Turn a portfolio outcome into a policy-checked action the person approves before anything runs.",
  mode: "always",
  tools: ["getPositions", "simulateAgentAction", "executeAgentAction"],
  body: [
    "1. `getPositions`, then `simulateAgentAction` for the action that reaches the outcome asked for.",
    "2. Propose it with a `supwallet-action` card (status `proposed`). The run waits for the person.",
    "3. Only after they confirm, call `executeAgentAction` with the card's id from their answer.",
    "Everything is simulated: say so if asked whether funds moved.",
  ].join("\n"),
};

/**
 * What the card answers with, which the runtime hands back as `visualize`'s result: the card's own id
 * rides along on a confirm, so the execution tool can replace that card with its receipt.
 */
export type SupWalletAnswer = { confirmed: true; cardId: string } | { cancelled: true; reason?: string };
type VisualizeAnswer = { ok?: boolean; kind?: string; response?: SupWalletAnswer };

const PROPOSE: DemoStep[] = [
  { kind: "tool", name: "getPositions", args: {} },
  (_o, text) => ({ kind: "tool", name: "simulateAgentAction", args: { action: actionOf(text) } }),
  (outputs, text) => {
    const action = actionOf(text);
    const sim = (outputs.at(-1) as SimulationOutput | undefined) ?? { policyBefore: SIMULATION[action].before, policyAfter: SIMULATION[action].after };
    return { kind: "tool", name: "visualize", lead: AGENT_ACTIONS[action].summary, args: { kind: SUPWALLET_ACTION_KIND, spec: proposalSpec(action, sim) } };
  },
  (outputs, text) => {
    const answer = (outputs.at(-1) as VisualizeAnswer | undefined)?.response;
    if (!answer || !("confirmed" in answer) || answer.confirmed !== true || !answer.cardId) {
      return { kind: "text", text: "Understood. Nothing was submitted, and the proposal stays here if you change your mind: ask again and I’ll re-check the policy first." };
    }
    const action = actionOf(text);
    const sim = outputs.find((o) => (o as SimulationOutput | null)?.passes !== undefined) as SimulationOutput | undefined;
    return {
      kind: "tool",
      name: "executeAgentAction",
      args: { action, proposalCardId: answer.cardId, ...(sim ? { policyBefore: sim.policyBefore, policyAfter: sim.policyAfter } : {}) },
    };
  },
  (outputs) => {
    const done = outputs.at(-1) as ExecutionOutput | undefined;
    if (done?.status !== "settled") return { kind: "text", text: "The action did not settle, so nothing changed." };
    return { kind: "text", text: `Settled as ${done.digest} after ${done.steps.length} steps. Simulated: no funds moved and nothing was signed.` };
  },
];

export const DEFI_SCRIPTS: DemoScript[] = [{ match: /[\s\S]*/, steps: PROPOSE }];

export function createSupWalletAgent(overrides: Partial<ExperienceAgentOptions> & { timing?: DefiTiming } = {}): ExperienceAgent {
  const { timing, ...rest } = overrides;
  return createExperienceAgent({
    experience: "defi",
    identity: "You are the SupWallet policy agent. All positions are synthetic and execution is simulated.",
    skill: DEFI_SKILL,
    tools: createDefiTools(timing),
    cardKinds: [SUPWALLET_ACTION_CARD],
    scripts: DEFI_SCRIPTS,
    fallback: PROPOSE,
    ...rest,
  });
}
