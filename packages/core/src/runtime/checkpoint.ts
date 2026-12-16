// Checkpoint/resume and the repeated-call guard for `runAgent`.
//
// Both follow super-protocol's docs/AGENT-LOOP.md (features `checkpoint` and `repeat-guard`), and the shared cases
// in ../conformance/agent-loop.v0.json pin them. The `state` of a checkpoint is the protocol's state, field for
// field, so a run saved by one implementation of the loop reads the same in another; what only `runAgent` needs
// (the messages it wrote, the tools a skill unlocked) sits next to it.

import type { FinishReason, Message, Usage } from "../content/types.js";
import { stripCardPayload } from "../cards/types.js";
import { AgentError } from "../errors.js";
import type { RunMode } from "./events.js";
import type { ToolCallRequest } from "./execute-tools.js";

/** A tool result as a checkpoint records it: what `tool-result` reported, plus what `runAgent` needs to carry on. */
export type CheckpointResult = {
  callId: string;
  name: string;
  output: unknown;
  failure?: string;
  ms: number;
  /** Tools this result unlocked (loadSkill). Super Chat only; not in the protocol state. */
  unlockTools?: string[];
};

/** The protocol's loop state, version 0 (super-protocol docs/AGENT-LOOP.md, section 5). JSON. */
export type AgentLoopState = {
  v: 0;
  runId: string;
  mode: RunMode;
  /** The step in progress (0-based). */
  step: number;
  /** Steps attempted so far, the one in progress included. */
  attempted: number;
  usage: Usage;
  /** One number per `stopWhen` condition: what it remembers across steps (the `consecutiveFailures` streak; 0 for the others). */
  streaks: number[];
  /** Calls the repeat guard has let through, in order. Empty when the guard is off. */
  seen: { name: string; input: unknown }[];
  /** What the run was waiting for: the model, tools, or the person. */
  phase: "model" | "tools" | "ask";
  stepFinish?: FinishReason;
  calls?: ToolCallRequest[];
  /** Results recorded so far this step, in the order they settled. */
  results?: CheckpointResult[];
  /** Confirm calls the person said yes to that have not reported back: run again on resume without asking. */
  approved?: string[];
  /** The call whose card is waiting on the person (phase `ask` only). */
  asking?: string;
};

/**
 * What `runAgent` hands to `onCheckpoint` after every change of state, and takes back as `resume`.
 *
 * Store the latest one (it is plain JSON) next to the thread. After a crash, a closed tab or a server restart, call
 * `runAgent` again with the SAME `messages` and config plus `resume: checkpoint`: the run carries on where it was,
 * re-asking the model for an unfinished step, re-running only the tools with no recorded result (same `callId`, so
 * a tool can use it as an idempotency key; tools are at-least-once), and announcing a pending approval again.
 */
export type RunCheckpoint = {
  state: AgentLoopState;
  /** The messages this run has added to history so far, as they are persisted (card payloads kept). */
  messages: Message[];
  /** Tool names exposed to the model this run, skill unlocks included. */
  toolNames?: string[];
  /** The provider's stored response the next step chains to (`useServerHistory`). */
  previousResponseId?: string;
};

/** Refuse a checkpoint this version cannot continue. A driver bug, so it throws rather than guessing. */
export function assertResumable(cp: RunCheckpoint | undefined): asserts cp is RunCheckpoint {
  const s = cp?.state;
  const ok =
    !!s &&
    s.v === 0 &&
    typeof s.runId === "string" &&
    (s.phase === "model" || ((s.phase === "tools" || s.phase === "ask") && Array.isArray(s.calls))) &&
    Number.isInteger(s.step) &&
    Array.isArray(cp.messages);
  if (!ok) throw new AgentError("invalid-request", "resume: this checkpoint is not one runAgent can continue (unknown version or phase).");
}

/** The history entries of a checkpoint as the provider is sent them: card payloads stripped, as a live run does. */
export function providerView(messages: readonly Message[]): Message[] {
  return messages.map((m) =>
    m.role === "tool"
      ? { ...m, parts: m.parts.map((p) => (p.type === "tool-result" ? { ...p, output: stripCardPayload(p.output) } : p)) }
      : m,
  );
}

// ── repeat guard ─────────────────────────────────────────────────────────────

export type RepeatGuardOptions = {
  /**
   * How many times one tool may be called with the same input in a run before further identical calls are
   * blocked. Default 1: the second identical call is blocked (the protocol's `repeatGuard: true`).
   */
  maxIdentical?: number;
};

/** The words the model reads for a blocked repeat. Fixed by the protocol (rule 12). */
export const repeatMessage = (name: string) =>
  `Repeated call: "${name}" was already called with the same input in this run. Use that result or change the arguments.`;

/** A JSON value with object keys sorted: two inputs are the same call when these strings are equal. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v,
  ) ?? "null";
}

/** Counts identical calls across a run. `seen` is the checkpoint's copy, in the order the calls were let through. */
export class RepeatGuard {
  readonly seen: { name: string; input: unknown }[] = [];
  private readonly counts = new Map<string, number>();
  constructor(readonly limit: number, restored: readonly { name: string; input: unknown }[] = []) {
    for (const c of restored) this.check(c.name, c.input);
  }
  /** Record the call and return 0 when it may run; otherwise how many identical calls already ran. */
  check(name: string, input: unknown): number {
    const key = `${name}\u0000${canonicalJson(input)}`;
    const n = this.counts.get(key) ?? 0;
    if (n >= this.limit) return n;
    this.counts.set(key, n + 1);
    this.seen.push({ name, input });
    return 0;
  }
}

export function repeatGuardLimit(option: boolean | RepeatGuardOptions | undefined): number | undefined {
  if (!option) return undefined;
  const n = option === true ? 1 : (option.maxIdentical ?? 1);
  if (!Number.isInteger(n) || n < 1) throw new AgentError("invalid-request", `repeatGuard.maxIdentical must be a whole number of at least 1, not ${String(n)}.`);
  return n;
}
