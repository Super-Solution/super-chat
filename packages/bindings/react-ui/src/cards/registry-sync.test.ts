import { describe, expect, it } from "vitest";
import { BUILTIN_CARDS, SURFACE_CARD_KIND } from "@supersolutions/super-harness-core";
import { BUILTIN_RENDERERS } from "./index.js";

describe("card registry / renderer sync", () => {
  // This is the guardrail. The reference implementation this design reacts to
  // kept parsers and render branches in two hand-maintained lists, and a card
  // that had one but not the other silently degraded to a "ran ✓" chip in
  // production. Here that drift fails the build instead.
  it("has a renderer for every registered card kind", () => {
    const defined = [...BUILTIN_CARDS.map((c) => c.kind), SURFACE_CARD_KIND].sort();
    const rendered = Object.keys(BUILTIN_RENDERERS).sort();
    expect(rendered).toEqual(defined);
  });

  it("has no renderer for a kind nothing validates", () => {
    const defined = new Set<string>([...BUILTIN_CARDS.map((c) => c.kind), SURFACE_CARD_KIND]);
    for (const kind of Object.keys(BUILTIN_RENDERERS)) {
      expect(defined.has(kind), `renderer "${kind}" has no card definition`).toBe(true);
    }
  });
});
