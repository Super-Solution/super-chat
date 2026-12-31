import { describe, expect, it } from "vitest";
import { describeCall, previewJson } from "./tool-display.js";

const tool = {
  display: {
    label: (input: unknown) => `Search “${(input as { q: string }).q}”`,
    summary: (output: unknown) => `${(output as { hits: unknown[] }).hits.length} results`,
  },
};

describe("describeCall", () => {
  it("says nothing for a tool with no display, so the row keeps the tool's name", () => {
    expect(describeCall(undefined, {}, {}, true)).toEqual({});
    expect(describeCall({}, {}, {}, true)).toEqual({});
  });

  it("labels the call, and summarises it only once it has finished", () => {
    expect(describeCall(tool, { q: "clause 3" }, undefined, false)).toEqual({ label: "Search “clause 3”", summary: undefined });
    expect(describeCall(tool, { q: "clause 3" }, { hits: [1, 2, 3, 4] }, true)).toEqual({ label: "Search “clause 3”", summary: "4 results" });
  });

  it("treats a function that throws, or answers with something that is not text, as absent", () => {
    const bad = { display: { label: () => { throw new Error("boom"); }, summary: () => 42 as unknown as string } };
    expect(describeCall(bad, {}, {}, true)).toEqual({ label: undefined, summary: undefined });
    // The model may send input the author did not expect; that is the tool's problem, not a crash.
    expect(describeCall(tool, null, { hits: [] }, true).label).toBeUndefined();
  });

  it("keeps a row to one line", () => {
    const long = { display: { label: () => `a\n${"word ".repeat(100)}` } };
    const { label } = describeCall(long, {}, {}, false);
    expect(label).not.toContain("\n");
    expect(label!.length).toBeLessThanOrEqual(140);
    expect(label!.endsWith("…")).toBe(true);
  });
});

describe("previewJson", () => {
  it("prints ordinary values as indented JSON", () => {
    expect(previewJson({ a: [1, 2] })).toBe('{\n  "a": [\n    1,\n    2\n  ]\n}');
  });

  it("answers a string for what JSON.stringify cannot print, instead of throwing out of a render", () => {
    const loop: Record<string, unknown> = { a: 1 };
    loop.self = loop;
    expect(previewJson(loop)).toContain('"self": "[Circular]"');
    expect(previewJson({ n: 10n })).toContain('"n": "10n"');
    expect(previewJson(undefined)).toBe("undefined");
    expect(previewJson(() => 1)).toBe("() => 1");
    expect(previewJson({ toJSON: () => { throw new Error("no"); } })).toBe("[could not be shown]");
  });

  it("does not call a value repeated in two places circular", () => {
    const shared = { x: 1 };
    const text = previewJson({ a: shared, b: shared, c: [shared, shared] });
    expect(text).not.toContain("Circular");
    expect(text.match(/"x": 1/g)).toHaveLength(4);
  });

  it("finds a loop several levels down", () => {
    const a: Record<string, unknown> = { name: "a" };
    const b = { name: "b", up: a };
    a.down = { b };
    (b as Record<string, unknown>).again = a;
    expect(previewJson(a)).toContain("[Circular]");
  });
});
