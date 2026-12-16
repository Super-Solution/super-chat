// The `layout` card: several cards drawn together as one.
//
// A layout has no state of its own and no buttons; it only places its children, in a stack or a grid. That is the
// line between it and a surface (surfaces/), which an agent assembles, keeps state in and puts controls on.
//
// Every child goes through the same registry check as a top-level card, built-in and custom kinds alike, so a layout
// is never a way to slip a malformed card past validation. Three limits:
//
//   • No interactive children. A card that asks the user something stays at the top level of the conversation,
//     never inside something else (card rule 2, types.ts).
//   • At most `LAYOUT_LIMITS.maxChildren` children, and layouts nest at most `LAYOUT_LIMITS.maxDepth` deep.
//   • A child's `source` is checked like any card's; the UI refreshes each child on its own.

import { estimateJsonTokens } from "../tokens/estimate.js";
import { isObj, type CardKindDefinition, type CardValidationContext, type CardValidation } from "./registry.js";
import type { CardSpec, LayoutCard } from "./types.js";

export const LAYOUT_LIMITS = {
  /** The most children one layout holds. */
  maxChildren: 6,
  /** How many layouts deep a card may sit: a layout inside a layout is fine, a third level is not. */
  maxDepth: 2,
} as const;

const ARRANGE = ["stack", "grid"];

/** Each child's own check, one level deeper. Without a registry (the definition called on its own) children are only shape-checked. */
function childProblem(child: unknown, index: number, ctx: CardValidationContext | undefined): CardValidation | undefined {
  const at = `layout.children[${index}]`;
  if (!isObj(child) || typeof child["kind"] !== "string") return { ok: false, error: `${at} must be a card spec with a string \`kind\`.` };
  if (!ctx) return undefined;
  if (ctx.registry.isInteractive(child["kind"])) {
    return {
      ok: false,
      error: `${at} is a ${child["kind"]} card, which asks the user something. Interactive cards cannot go inside a layout; send it as its own card.`,
    };
  }
  const verdict = ctx.registry.validate(child, ctx.depth + 1);
  if (!verdict.ok) return { ok: false, error: `${at}: ${verdict.error}`, ...(verdict.expected ? { expected: verdict.expected } : {}) };
  return undefined;
}

export const layoutCard: CardKindDefinition = {
  kind: "layout",
  summary:
    "Several cards shown together as one: a stack, or a grid of 2 or 3 columns. Each child is another non-interactive card spec. For pieces read side by side.",
  schema: {
    type: "object",
    required: ["kind", "arrange", "children"],
    properties: {
      kind: { const: "layout" },
      title: { type: "string" },
      arrange: { type: "string", enum: ARRANGE },
      columns: { type: "number", enum: [2, 3], description: "Grid columns. Ignored for a stack; narrow screens show one column." },
      children: {
        type: "array",
        // A literal, not LAYOUT_LIMITS read here: a property read at load keeps this whole definition in every bundle.
        description: "1 to 6 card specs of any non-interactive kind above, each with its own `kind`.",
        items: { type: "object", required: ["kind"], properties: { kind: { type: "string" } } },
      },
    },
  },
  estimateTokens(spec, ctx) {
    const children = (spec as LayoutCard).children;
    if (!ctx || !Array.isArray(children)) return estimateJsonTokens(spec);
    const own = estimateJsonTokens({ ...spec, children: [] });
    return children.reduce((sum, child) => sum + (ctx.registry.estimateTokens(child, ctx.depth + 1) ?? estimateJsonTokens(child)), own);
  },
  validate(spec, ctx) {
    if (!isObj(spec)) return { ok: false, error: "layout spec must be an object." };
    const depth = ctx?.depth ?? 0;
    if (depth >= LAYOUT_LIMITS.maxDepth) {
      return { ok: false, error: `Layouts nest at most ${LAYOUT_LIMITS.maxDepth} deep. Put these cards in the layout above instead.` };
    }
    if (!ARRANGE.includes(spec["arrange"] as string)) return { ok: false, error: 'layout.arrange must be "stack" or "grid".', expected: 'arrange: "stack" | "grid"' };
    if (spec["columns"] !== undefined && spec["columns"] !== 2 && spec["columns"] !== 3) return { ok: false, error: "layout.columns must be 2 or 3." };
    const children = spec["children"];
    if (!Array.isArray(children) || children.length === 0) return { ok: false, error: "layout.children must be an array of at least 1 card spec.", expected: "children: [{ kind, … }]" };
    if (children.length > LAYOUT_LIMITS.maxChildren) {
      return { ok: false, error: `layout.children holds at most ${LAYOUT_LIMITS.maxChildren} cards (got ${children.length}). Split them into more than one card.` };
    }
    for (let i = 0; i < children.length; i++) {
      const problem = childProblem(children[i], i, ctx);
      if (problem) return problem;
    }
    return { ok: true };
  },
  // Each child streams on its own: the ones that have fully arrived are shown whole, the one still arriving as its
  // kind's own preview (or not yet, when its kind keeps a skeleton). Children arrive in order, so only the last can
  // be incomplete.
  partial(spec, ctx) {
    if (!ctx || !ARRANGE.includes(spec["arrange"] as string)) return undefined;
    const raw = Array.isArray(spec["children"]) ? spec["children"].slice(0, LAYOUT_LIMITS.maxChildren) : [];
    const children: CardSpec[] = [];
    for (let i = 0; i < raw.length; i++) {
      const child = raw[i];
      if (!isObj(child) || typeof child["kind"] !== "string" || ctx.registry.isInteractive(child["kind"])) break;
      const last = i === raw.length - 1;
      if (!last && ctx.registry.validate(child, ctx.depth + 1).ok) {
        children.push(child as CardSpec);
        continue;
      }
      // The child still arriving: its own preview, else the child whole if it already validates.
      const preview = ctx.registry.partial(child, ctx.depth + 1) ?? (ctx.registry.validate(child, ctx.depth + 1).ok ? (child as CardSpec) : undefined);
      if (preview) children.push(preview);
      break;
    }
    if (!children.length) return undefined;
    return { ...spec, kind: "layout", children } as CardSpec;
  },
};
