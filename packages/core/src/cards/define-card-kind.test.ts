import { describe, expect, it, vi } from "vitest";
import { BUILTIN_CARDS } from "./builtin.js";
import { CardRegistry, defineCardKind, type CardKindDefinition } from "./registry.js";

const schema = {
  type: "object",
  properties: {
    title: { type: "string" },
    rows: { type: "array", items: { type: "object", properties: { label: { type: "string" }, value: { type: ["number", "string"] } } } },
  },
  required: ["rows"],
};

describe("defineCardKind", () => {
  it("returns a wrongly typed field of a custom kind to the model as an error", () => {
    const registry = new CardRegistry([...BUILTIN_CARDS, defineCardKind({ kind: "rows", summary: "Labelled rows.", schema })]);
    expect(registry.validate({ kind: "rows", rows: [null] })).toEqual({ ok: false, error: "rows.rows[0] must be an object (got null).", expected: "the types in the card's schema" });
    expect(registry.validate({ kind: "rows", rows: "a, b" })).toMatchObject({ ok: false, error: "rows.rows must be an array (got string)." });
    expect(registry.validate({ kind: "rows", rows: [{ label: "a", value: true }] })).toMatchObject({ ok: false, error: "rows.rows[0].value must be one of number, string (got boolean)." });
    expect(registry.validate({ kind: "rows", title: ["x"], rows: [] })).toMatchObject({ ok: false, error: "rows.title must be a string (got array)." });
  });

  it("accepts a correctly typed spec, with optional fields absent or null", () => {
    const def = defineCardKind({ kind: "rows", summary: "Labelled rows.", schema });
    expect(def.validate({ kind: "rows", title: "T", rows: [{ label: "a", value: 1 }, { label: "b", value: "2" }] })).toEqual({ ok: true });
    expect(def.validate({ kind: "rows", title: null, rows: [] })).toEqual({ ok: true });
  });

  it("runs the kind's own validator first, and its error wins", () => {
    const own = vi.fn((spec: unknown) =>
      (spec as { rows?: unknown[] }).rows?.length ? { ok: true as const } : { ok: false as const, error: "rows needs at least one row." });
    const def = defineCardKind({ kind: "rows", summary: "Labelled rows.", schema, validate: own });
    // Wrong types AND empty: the kind's own message is the one the model gets.
    expect(def.validate({ kind: "rows", title: 1, rows: [] })).toEqual({ ok: false, error: "rows needs at least one row." });
    expect(def.validate({ kind: "rows", rows: [{ label: 2 }] })).toMatchObject({ ok: false, error: "rows.rows[0].label must be a string (got number)." });
    expect(own).toHaveBeenCalledTimes(2);
  });

  it("keeps every other field of the definition", () => {
    const partial = (spec: Record<string, unknown>) => ({ ...spec, kind: "rows" });
    const def = defineCardKind({ kind: "rows", summary: "Labelled rows.", schema, interactive: true, partial });
    expect(def).toMatchObject({ kind: "rows", summary: "Labelled rows.", schema, interactive: true, partial });
  });

  it("does not wrap a definition twice", () => {
    const own = vi.fn(() => ({ ok: true as const }));
    const once = defineCardKind({ kind: "rows", summary: "Labelled rows.", schema, validate: own });
    expect(defineCardKind(once)).toBe(once);
    once.validate({ kind: "rows", rows: [] });
    expect(own).toHaveBeenCalledTimes(1);
  });

  it("is what every built-in kind is defined with", () => {
    for (const def of BUILTIN_CARDS) expect(defineCardKind(def as CardKindDefinition)).toBe(def);
    // A built-in validator that reads only the fields it names still rejects a wrongly typed entry.
    expect(new CardRegistry(BUILTIN_CARDS).validate({ kind: "table", columns: [{ key: "a", label: "A" }], rows: [null] }).ok).toBe(false);
  });
});
