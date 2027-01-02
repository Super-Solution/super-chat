// Reading a run back, for the experience pages and their Inspect drawer.
//
// Everything here is a pure function of what the runtime produced: the
// `RunState` the client reduces from run events, the committed messages, and
// the metering records the run emitted. Nothing is looked up in a table of
// stages, so what the drawer says is what happened.

import {
  formatQuotes,
  quotesOf,
  type Card,
  type ContentPart,
  type Message,
  type MeteringRecord,
  type RunState,
} from "@supersolutions/super-harness-core";

export type RunInspection = {
  status: RunState["status"];
  /** Skills the context builder loaded for this run, from the `context-built` trace. */
  skills: string[];
  /** Tools the model called, in call order, each once. */
  toolsCalled: string[];
  /** Tools the model was offered this run. */
  toolsExposed: string[];
  /** Card kinds the run produced. */
  cards: string[];
  /** Kinds of content the run produced (text, tool calls, cards). */
  content: string[];
  /** From the metering records: the provider id and the model the request named. */
  provider: string | null;
  model: string | null;
  steps: number;
  /** Provider calls metered so far (one record each). */
  providerCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  /** The run record's wall time once it has finished; the steps' sum while it runs. */
  durationMs: number | null;
  /** Where the token figures came from, as the metering record says. */
  usageSource: MeteringRecord["source"] | null;
};

const EMPTY: RunInspection = {
  status: "idle",
  skills: [],
  toolsCalled: [],
  toolsExposed: [],
  cards: [],
  content: [],
  provider: null,
  model: null,
  steps: 0,
  providerCalls: 0,
  inputTokens: null,
  outputTokens: null,
  durationMs: null,
  usageSource: null,
};

const unique = <T,>(items: readonly T[]): T[] => [...new Set(items)];

/** `contract-review(always), x(matched)` → `["contract-review", "x"]`; "none matched" → `[]`. */
export function skillsOfTrace(run: RunState): string[] {
  const detail = run.trace?.entries.find((e) => e.id === "skills")?.detail ?? "";
  if (!detail || detail === "none matched") return [];
  return detail
    .split(",")
    .map((s) => s.trim().replace(/\(.*\)$/, ""))
    .filter(Boolean);
}

export function inspectRun(run: RunState | undefined, records: readonly MeteringRecord[]): RunInspection {
  if (!run || !run.runId || run.status === "idle") return EMPTY;
  const mine = records.filter((r) => r.runId === run.runId);
  const steps = mine.filter((r) => r.scope === "step");
  const summary = mine.find((r) => r.scope === "run");
  const sum = (pick: (r: MeteringRecord) => number | undefined): number | null => {
    if (summary) return pick(summary) ?? null;
    const values = steps.map(pick).filter((v): v is number => typeof v === "number");
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  };
  const latest = summary ?? steps.at(-1);

  const content = unique([
    ...run.parts.map((p) => p.type),
    ...(run.cards.length ? ["card"] : []),
  ]).filter((t) => t !== "tool-result");

  return {
    status: run.status,
    skills: skillsOfTrace(run),
    toolsCalled: unique(run.parts.flatMap((p) => (p.type === "tool-call" ? [p.name] : []))),
    toolsExposed: run.toolNames ?? [],
    cards: unique(run.cards.map((c) => String((c.spec as { kind?: unknown }).kind ?? "unknown"))),
    content,
    provider: latest?.provider ?? null,
    model: latest?.requestedModel ?? null,
    steps: run.steps,
    providerCalls: steps.length,
    inputTokens: sum((r) => r.usage.inputTokens),
    outputTokens: sum((r) => r.usage.outputTokens),
    durationMs: summary ? summary.durationMs : steps.length ? steps.reduce((n, r) => n + r.durationMs, 0) : null,
    usageSource: latest?.source ?? null,
  };
}

// ── turns ──────────────────────────────────────────────────────────────────

/** What an assistant turn shows, in the order it happened. */
export type TurnBlock =
  | { type: "text"; key: string; text: string }
  | { type: "card"; key: string; card: Card };

/** The cards a committed assistant message carries (artifact parts), as the kit's Thread reads them. */
export function cardsOfMessage(message: Message): Card[] {
  const cards: Card[] = [];
  for (const p of message.parts) {
    if (p.type !== "artifact" || !p.kind.startsWith("card:")) continue;
    if (typeof p.data !== "object" || p.data === null || Array.isArray(p.data)) continue;
    const expired = (p.data as { expired?: boolean }).expired === true;
    cards.push({
      id: p.id,
      spec: p.data as Card["spec"],
      ...(p.action ? { action: p.action as Card["action"] } : {}),
      ...(p.callId ? { callId: p.callId } : {}),
      ...(expired ? { expired: true } : {}),
    });
  }
  return cards;
}

/**
 * Text and cards in the order they happened: each card right after the tool
 * call that produced it, text where the model wrote it.
 */
export function turnBlocks(parts: readonly ContentPart[], cards: readonly Card[]): TurnBlock[] {
  const blocks: TurnBlock[] = [];
  const placed = new Set<string>();
  parts.forEach((p, i) => {
    if (p.type === "text" && p.text.trim()) {
      const prev = blocks.at(-1);
      if (prev?.type === "text") blocks[blocks.length - 1] = { ...prev, text: `${prev.text}${p.text}` };
      else blocks.push({ type: "text", key: `t${i}`, text: p.text });
    }
    if (p.type === "tool-call") {
      for (const card of cards) {
        if (card.callId === p.callId && !placed.has(card.id)) {
          placed.add(card.id);
          blocks.push({ type: "card", key: card.id, card });
        }
      }
    }
  });
  for (const card of cards) if (!placed.has(card.id)) blocks.push({ type: "card", key: card.id, card });
  return blocks;
}

/** What the person typed, without the quote prefix the client flattened into it. */
export function userTextOf(message: Message): string {
  const text = message.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
  const quotes = quotesOf(message.metadata);
  if (!quotes.length) return text;
  const prefix = formatQuotes(quotes);
  return text.startsWith(prefix) ? text.slice(prefix.length).trim() : text;
}

/** Outputs of every successful call of `tool`, oldest first: committed turns, then the live run. */
export function toolOutputs<T = unknown>(tool: string, messages: readonly Message[], run?: RunState): T[] {
  const fromParts = (parts: readonly ContentPart[]) =>
    parts.flatMap((p) => (p.type === "tool-result" && p.name === tool && !p.failure ? [p.output as T] : []));
  const committed = messages.flatMap((m) => (m.role === "tool" || m.role === "assistant" ? fromParts(m.parts) : []));
  // A finished run's parts are already in the committed messages.
  const live = run && (run.status === "running" || run.status === "awaiting-user") ? fromParts(run.parts) : [];
  return [...committed, ...live];
}

/** The label of what the run is doing now: the pending tool's loading hint, else its name. */
export function activityOf(run: RunState | undefined): { tool?: string; label?: string } {
  if (!run) return {};
  const pending = Object.values(run.pendingTools ?? {});
  const partial = Object.values(run.partialTools ?? {});
  const current = pending.at(-1) ?? partial.at(-1);
  if (!current) return {};
  return { tool: current.name, ...(current.loading?.label ? { label: current.loading.label } : {}) };
}
