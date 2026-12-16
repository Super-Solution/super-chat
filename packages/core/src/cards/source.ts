// Card data binding: refresh a card's data from a tool, without the model.
//
// A bindable card (`CardKindDefinition.bindable`) may carry a `source`. The UI calls that tool again when the person
// presses refresh, or on a timer while the card is on screen, and swaps in the new data. Three rules keep this from
// becoming a way around the agent's authority:
//
//   1. Only `side: "read"` tools. A refresh happens without anyone deciding to act; a tool that changes something
//      must never run that way. A tool that leaves `side` out is not assumed to be read-only.
//   2. The same grant as a person's button press on a surface: the presets' tools with deny applied last, and not a
//      skill's `allow` (a skill grants relevance for a turn, not authority that outlives it on a card).
//   3. A card cannot refresh faster than `CARD_SOURCE_LIMITS`, whatever its spec asks for.
//
// The result is not written to the conversation and the model is not told. What the UI does with it is the
// binding's business (react-ui keeps it beside the card and marks the card "updated after the reply").
//
// `AgentClient.invokeTool` (roadmap 6.1) is the general "run a tool from the app's UI" entry. A card refresh uses the
// same `CardSourceInvocation` shape it returns, so a host can wire `invokeTool(name, input, { origin: "card", cardId })`
// in as the runner once it can take that origin; until then `createCardSourceRunner` does the same gate here.

import { nextId } from "../content/parts.js";
import { executeToolCall, type ToolCallRequest } from "../runtime/execute-tools.js";
import { checkSchema } from "../surfaces/schema-check.js";
import { surfaceActionTools } from "../surfaces/action-run.js";
import type { ToolRegistry } from "../tools/registry.js";
import type { ToolDefinition, ToolResolution } from "../tools/types.js";
import type { CardRegistry } from "./registry.js";
import { CARD_SOURCE_LIMITS, type CardSource } from "./source-shape.js";
import { CARD_KEY, isCardCarrier, type CardSpec } from "./types.js";

/**
 * What a refresh came to. The same shape as `AgentClient.invokeTool`'s result, so either can run a card's source.
 * `output` is what the tool returned.
 */
export type CardSourceInvocation = {
  state: "done" | "failed" | "cancelled" | "refused";
  output?: unknown;
  /** Why it failed or was refused, as a kind: the tool's failure, or `"rate-limited"` for a refresh asked too soon. */
  failure?: string;
  /** A sentence for the person. */
  message?: string;
};

/** Runs a card's source. The UI calls it; the host decides what it is wired to. */
export type CardSourceRunner = (source: CardSource, ctx: { cardId: string; signal?: AbortSignal }) => Promise<CardSourceInvocation>;

export type CardSourceAuthorization = { ok: true; tool: ToolDefinition } | { ok: false; reason: string };

/**
 * Whether `source` may run right now: a tool the presets grant (deny last, a skill's `allow` not counted), declared
 * `side: "read"`, and given input its schema accepts. Decided at each refresh, not when the card was drawn: what was
 * allowed then may not be now.
 */
export function authorizeCardSource(source: CardSource, tools: ToolRegistry, resolution: ToolResolution): CardSourceAuthorization {
  const tool = surfaceActionTools(tools, resolution).find((t) => t.name === source.tool);
  if (!tool) return { ok: false, reason: `"${source.tool}" is not permitted here.` };
  if (tool.side !== "read") return { ok: false, reason: `"${source.tool}" can change something, so a card cannot refresh from it.` };
  const problems = checkSchema(tool.inputSchema, source.input ?? {});
  if (problems.length) return { ok: false, reason: `"${source.tool}" received invalid input: ${problems[0]!.message}` };
  return { ok: true, tool };
}

export type CardSourceRunnerOptions = {
  tools: ToolRegistry;
  /** The grant in force. A function is read at each refresh, so a preset turned off stops the card's refreshes. */
  resolution: ToolResolution | (() => ToolResolution);
  vars?: Record<string, unknown> | (() => Record<string, unknown>);
  timeoutMs?: number;
  /** For a source tool the host runs itself (no `execute`). */
  onHostTool?: (call: ToolCallRequest) => Promise<unknown>;
  /** The shortest gap between two refreshes of one card. Never below `CARD_SOURCE_LIMITS.minGapMs`. */
  minGapMs?: number;
  /** For tests. */
  now?: () => number;
};

/**
 * A runner that checks a source with `authorizeCardSource` and runs its tool directly, the way a model's call runs
 * (timeout, host tools, a card the tool attaches). One refresh per card at a time: a second call while one is in
 * flight gets the same promise. A call sooner than `minGapMs` after the last one is refused as `"rate-limited"`.
 */
export function createCardSourceRunner(options: CardSourceRunnerOptions): CardSourceRunner {
  const gap = Math.max(CARD_SOURCE_LIMITS.minGapMs, options.minGapMs ?? 0);
  const now = options.now ?? Date.now;
  const last = new Map<string, number>();
  const inFlight = new Map<string, Promise<CardSourceInvocation>>();

  const run = async (source: CardSource, cardId: string, signal?: AbortSignal): Promise<CardSourceInvocation> => {
    const resolution = typeof options.resolution === "function" ? options.resolution() : options.resolution;
    const verdict = authorizeCardSource(source, options.tools, resolution);
    if (!verdict.ok) return { state: "refused", failure: "not-permitted", message: verdict.reason };
    const vars = typeof options.vars === "function" ? options.vars() : (options.vars ?? {});
    const outcome = await executeToolCall(
      { callId: nextId("call_card"), name: verdict.tool.name, input: source.input ?? {} },
      {
        tools: [verdict.tool],
        vars,
        ...(signal ? { signal } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.onHostTool ? { onHostTool: options.onHostTool } : {}),
      },
    );
    if (signal?.aborted) return { state: "cancelled", message: "Cancelled." };
    if (outcome.failure) {
      const error = outcome.output && typeof outcome.output === "object" ? (outcome.output as { error?: unknown }).error : undefined;
      return { state: "failed", output: outcome.output, failure: outcome.failure, message: typeof error === "string" ? error : `${source.tool} failed.` };
    }
    return { state: "done", output: outcome.output };
  };

  return (source, { cardId, signal }) => {
    const running = inFlight.get(cardId);
    if (running) return running;
    const at = now();
    const previous = last.get(cardId);
    if (previous !== undefined && at - previous < gap) {
      return Promise.resolve({ state: "refused", failure: "rate-limited", message: "Refreshed a moment ago. Try again shortly." });
    }
    last.set(cardId, at);
    const promise = run(source, cardId, signal).finally(() => inFlight.delete(cardId));
    inFlight.set(cardId, promise);
    return promise;
  };
}

/** The fields a refresh may replace on a card of this kind, or `undefined` when the kind is not bindable. */
export function bindableFields(registry: CardRegistry, spec: CardSpec): readonly string[] | "all" | undefined {
  const bindable = registry.get(spec.kind)?.bindable;
  if (!bindable) return undefined;
  return bindable === true ? "all" : bindable;
}

export type CardSourceApplied = { ok: true; spec: CardSpec } | { ok: false; error: string };

/**
 * The card as it reads after a refresh: `spec` with its bindable fields replaced from the tool's `output`.
 *
 * The output may be a card of the same kind (`withCard(data, spec)` or `{ output, card }`), whose bindable fields are
 * taken, or plain data whose bindable fields are taken directly (what `invokeTool` hands back, card stripped).
 * `kind` and `source` never change. The result must pass the registry's `validate`, so a tool that returns something
 * the card cannot draw leaves the card as it was and says why.
 */
export function applyCardSourceOutput(registry: CardRegistry, spec: CardSpec, output: unknown): CardSourceApplied {
  const fields = bindableFields(registry, spec);
  if (!fields) return { ok: false, error: `A ${spec.kind} card cannot be refreshed.` };
  let data: Record<string, unknown> | undefined;
  if (isCardCarrier(output)) {
    const carried = output[CARD_KEY].spec as Record<string, unknown>;
    if (carried["kind"] !== spec.kind) return { ok: false, error: `The tool returned a ${String(carried["kind"])} card, not a ${spec.kind} card.` };
    data = carried;
  } else if (output && typeof output === "object" && !Array.isArray(output)) {
    data = output as Record<string, unknown>;
  }
  if (!data) return { ok: false, error: "The tool returned nothing this card can show." };
  const next: Record<string, unknown> = { ...spec };
  let changed = false;
  for (const [key, value] of Object.entries(data)) {
    if (key === "kind" || key === "source" || key === CARD_KEY) continue;
    if (fields !== "all" && !fields.includes(key)) continue;
    next[key] = value;
    changed = true;
  }
  if (!changed) return { ok: false, error: "The tool returned nothing this card can show." };
  const verdict = registry.validate(next);
  if (!verdict.ok) return { ok: false, error: verdict.error };
  return { ok: true, spec: next as CardSpec };
}

export { CARD_SOURCE_LIMITS, cardSourceSchema, getCardSource, type CardRefresh, type CardSource } from "./source-shape.js";
