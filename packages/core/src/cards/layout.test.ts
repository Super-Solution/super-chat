import { describe, expect, it } from "vitest";
import { BUILTIN_CARDS } from "./builtin.js";
import { LAYOUT_LIMITS } from "./layout.js";
import { CardRegistry, defineCardKind } from "./registry.js";
import { estimateJsonTokens } from "../tokens/estimate.js";

const stats = { kind: "stats", items: [{ label: "Open", value: 12 }] };
const table = { kind: "table", columns: [{ key: "a", label: "A" }], rows: [{ a: 1 }] };
const registry = () => new CardRegistry(BUILTIN_CARDS);

describe("layout card", () => {
  it("accepts a stack or grid of registered non-interactive kinds", () => {
    expect(registry().validate({ kind: "layout", arrange: "stack", children: [stats, table] })).toEqual({ ok: true });
    expect(registry().validate({ kind: "layout", arrange: "grid", columns: 3, children: [stats, table, stats] })).toEqual({ ok: true });
  });

  it("checks every child with the registry, custom kinds included, and names the child that failed", () => {
    const quote = defineCardKind({ kind: "quote", summary: "A quote.", schema: { type: "object", required: ["price"], properties: { price: { type: "number" } } } });
    const r = new CardRegistry([...BUILTIN_CARDS, quote]);
    expect(r.validate({ kind: "layout", arrange: "stack", children: [stats, { kind: "quote", price: 3 }] })).toEqual({ ok: true });
    expect(r.validate({ kind: "layout", arrange: "stack", children: [stats, { kind: "quote", price: "3" }] })).toMatchObject({
      ok: false,
      error: "layout.children[1]: quote.price must be a number (got string).",
    });
    expect(r.validate({ kind: "layout", arrange: "stack", children: [{ kind: "sankey" }] })).toMatchObject({
      ok: false,
      error: 'layout.children[0]: Unknown card kind "sankey".',
    });
  });

  it("refuses interactive children: a question stays at the top level", () => {
    const confirm = { kind: "confirm", title: "Go?", summary: [] };
    const result = registry().validate({ kind: "layout", arrange: "stack", children: [stats, confirm] });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toMatch(/children\[1\] is a confirm card.*cannot go inside a layout/);
  });

  it("holds at most maxChildren children and at least one", () => {
    const many = Array.from({ length: LAYOUT_LIMITS.maxChildren + 1 }, () => stats);
    expect(registry().validate({ kind: "layout", arrange: "grid", children: many })).toMatchObject({ ok: false, error: expect.stringMatching(/at most 6 cards \(got 7\)/) });
    expect(registry().validate({ kind: "layout", arrange: "grid", children: [] }).ok).toBe(false);
    expect(registry().validate({ kind: "layout", arrange: "grid", children: many.slice(0, LAYOUT_LIMITS.maxChildren) }).ok).toBe(true);
  });

  it("nests two deep, not three", () => {
    const inner = { kind: "layout", arrange: "grid", children: [stats, stats] };
    expect(registry().validate({ kind: "layout", arrange: "stack", children: [inner, table] })).toEqual({ ok: true });
    const third = { kind: "layout", arrange: "stack", children: [{ kind: "layout", arrange: "stack", children: [inner] }] };
    expect(registry().validate(third)).toMatchObject({ ok: false, error: expect.stringMatching(/nest at most 2 deep/) });
  });

  it("checks arrange and columns", () => {
    expect(registry().validate({ kind: "layout", arrange: "row", children: [stats] }).ok).toBe(false);
    expect(registry().validate({ kind: "layout", arrange: "grid", columns: 4, children: [stats] }).ok).toBe(false);
  });

  it("estimates tokens as its children's estimates plus its own frame", () => {
    const spec = { kind: "layout", arrange: "stack", children: [stats, table] } as const;
    const r = registry();
    const children = estimateJsonTokens(stats) + estimateJsonTokens(table);
    const estimate = r.estimateTokens(spec as never)!;
    expect(estimate).toBeGreaterThanOrEqual(children);
    expect(estimate).toBe(children + estimateJsonTokens({ ...spec, children: [] }));
  });

  it("streams child by child: finished children whole, the last as its own preview", () => {
    const r = registry();
    // The second child is a table whose second row is still arriving.
    const streaming = { kind: "layout", arrange: "stack", children: [stats, { kind: "table", columns: [{ key: "a", label: "A" }], rows: [{ a: 1 }, {}] }] };
    const preview = r.partial(streaming) as { children: { kind: string; rows?: unknown[] }[] };
    expect(preview.children).toHaveLength(2);
    expect(preview.children[0]).toEqual(stats);
    expect(preview.children[1]!.rows).toEqual([{ a: 1 }]);
    // Nothing yet to show, nothing previewed.
    expect(r.partial({ kind: "layout", arrange: "stack", children: [{}] })).toBeUndefined();
    // An interactive child stops the preview where it starts.
    expect((r.partial({ kind: "layout", arrange: "stack", children: [stats, { kind: "confirm" }] }) as { children: unknown[] }).children).toHaveLength(1);
  });

  it("tells the model the same limit it enforces (the schema text is a literal, kept in step here)", () => {
    const children = (registry().get("layout")!.schema as { properties: { children: { description: string } } }).properties.children;
    expect(children.description).toContain(`1 to ${LAYOUT_LIMITS.maxChildren} card specs`);
  });

  it("is a built-in kind with a domain-neutral summary", () => {
    const def = registry().get("layout")!;
    expect(def.interactive).toBeFalsy();
    expect(registry().describe()).toContain("- layout: ");
  });
});
