// The `source` a bindable card may carry: which tool refreshes it, with what input, and how often.
//
// Only the shape lives here, so the registry can reject a malformed `source` without pulling in the code that runs
// one (source.ts). What a refresh may call, and what it may replace, is decided there.

import type { JSONSchema } from "../providers/types.js";
import type { CardValidation } from "./registry.js";

/** How a bound card refreshes: only when the person asks (the default), or also on a timer while it is on screen. */
export type CardRefresh = "manual" | { everyMs: number };

/**
 * Where a card's data comes from, so the UI can fetch it again without asking the model.
 *
 * The tool must be a `side: "read"` tool granted by the run's presets (deny applied last). Its result replaces the
 * card's bindable fields; nothing is written to the conversation and the model is not told.
 */
export type CardSource = {
  /** The tool to call. */
  tool: string;
  /** Its input. Checked against the tool's schema on every refresh. */
  input?: Record<string, unknown>;
  refresh?: CardRefresh;
};

/** The limits a source is held to. A card cannot refresh itself more often than this, whatever it asks for. */
export const CARD_SOURCE_LIMITS = {
  /** The shortest `refresh.everyMs` accepted. */
  minEveryMs: 5_000,
  /** The shortest gap between two refreshes of one card, a person's included. */
  minGapMs: 1_000,
} as const;

/** The `source` property a bindable kind adds to its schema, so the model is told it may send one. */
export const cardSourceSchema: JSONSchema = {
  type: "object",
  description:
    "Optional. A read-only tool that returns fresh data for this card, so the person can refresh it without asking again. Only tools you were given; never one that changes anything.",
  required: ["tool"],
  properties: {
    tool: { type: "string", description: "The tool's name." },
    input: { type: "object", description: "The tool's input." },
    refresh: {
      // A literal, not CARD_SOURCE_LIMITS read here: a property read at load keeps this schema in every bundle.
      description: '"manual" (a refresh button, the default) or { everyMs } to refresh on a timer while the card is visible; at least 5000.',
      anyOf: [
        { type: "string", enum: ["manual"] },
        { type: "object", required: ["everyMs"], properties: { everyMs: { type: "number" } } },
      ],
    },
  },
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The card's `source`, when it has a well-formed one. */
export function getCardSource(spec: unknown): CardSource | undefined {
  if (!isObj(spec)) return undefined;
  const source = spec["source"];
  return isObj(source) && typeof source["tool"] === "string" && source["tool"] ? (source as CardSource) : undefined;
}

/** Why a spec's `source` cannot be accepted, or `undefined`. Called by `CardRegistry.validate` for every kind. */
export function cardSourceProblem(spec: Record<string, unknown>, kind: string, bindable: boolean): CardValidation | undefined {
  if (!("source" in spec) || spec["source"] === undefined || spec["source"] === null) return undefined;
  if (!bindable) return { ok: false, error: `A ${kind} card cannot carry \`source\`: it is not refreshable. Leave \`source\` out.` };
  const source = spec["source"];
  if (!isObj(source) || typeof source["tool"] !== "string" || !source["tool"]) {
    return { ok: false, error: `${kind}.source needs a string \`tool\`.`, expected: '{ tool: "<read tool>", input?: {…}, refresh?: "manual" | { everyMs } }' };
  }
  if (source["input"] !== undefined && !isObj(source["input"])) return { ok: false, error: `${kind}.source.input must be an object.` };
  const refresh = source["refresh"];
  if (refresh === undefined || refresh === "manual") return undefined;
  if (!isObj(refresh) || typeof refresh["everyMs"] !== "number" || !Number.isFinite(refresh["everyMs"])) {
    return { ok: false, error: `${kind}.source.refresh must be "manual" or { everyMs: number }.` };
  }
  if (refresh["everyMs"] < CARD_SOURCE_LIMITS.minEveryMs) {
    return { ok: false, error: `${kind}.source.refresh.everyMs must be at least ${CARD_SOURCE_LIMITS.minEveryMs}.`, expected: `{ everyMs: ${CARD_SOURCE_LIMITS.minEveryMs} } or more` };
  }
  return undefined;
}
