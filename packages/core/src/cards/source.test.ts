import { describe, expect, it, vi } from "vitest";
import { BUILTIN_CARDS } from "./builtin.js";
import { CardRegistry, defineCardKind } from "./registry.js";
import { applyCardSourceOutput, authorizeCardSource, CARD_SOURCE_LIMITS, cardSourceSchema, createCardSourceRunner, getCardSource } from "./source.js";
import { withCard, type CardSpec } from "./types.js";
import { ToolRegistry } from "../tools/registry.js";
import type { ToolDefinition } from "../tools/types.js";

const input = { type: "object", properties: { region: { type: "string" } } } as const;
const tool = (name: string, side: ToolDefinition["side"], execute: ToolDefinition["execute"] = () => ({ items: [{ label: "Open", value: 7 }] })): ToolDefinition => ({
  name,
  description: name,
  inputSchema: input,
  ...(side ? { side } : {}),
  execute,
});

function tools() {
  const t = new ToolRegistry();
  t.register(tool("readStats", "read"), ["observer"]);
  t.register(tool("writeStats", "write"), ["observer"]);
  t.register(tool("confirmStats", "confirm"), ["observer"]);
  t.register(tool("unsidedStats", undefined), ["observer"]);
  t.register(tool("executorOnly", "read"), ["executor"]);
  return t;
}
const observer = { presets: ["observer"] };
const stats = { kind: "stats", items: [{ label: "Open", value: 1 }], source: { tool: "readStats" } } as CardSpec;

describe("card source: validation", () => {
  const registry = new CardRegistry(BUILTIN_CARDS);

  it("lets table, stats and chart carry a source", () => {
    expect(registry.validate(stats)).toEqual({ ok: true });
    expect(registry.validate({ kind: "table", columns: [{ key: "a", label: "A" }], rows: [], source: { tool: "t", input: { q: 1 }, refresh: { everyMs: 60_000 } } })).toEqual({ ok: true });
    expect(registry.validate({ kind: "chart", series: [{ name: "s", points: [[1, 2]] }], source: { tool: "t", refresh: "manual" } })).toEqual({ ok: true });
  });

  it("refuses a source on a kind that is not bindable", () => {
    expect(registry.validate({ kind: "markdown", body: "x", source: { tool: "t" } })).toMatchObject({ ok: false, error: expect.stringMatching(/markdown card cannot carry `source`/) });
    const custom = defineCardKind({ kind: "note", summary: "A note.", schema: { type: "object" } });
    expect(new CardRegistry([custom]).validate({ kind: "note", source: { tool: "t" } }).ok).toBe(false);
    const bindable = defineCardKind({ kind: "note", summary: "A note.", schema: { type: "object" }, bindable: true });
    expect(new CardRegistry([bindable]).validate({ kind: "note", source: { tool: "t" } }).ok).toBe(true);
  });

  it("caps how often a card may refresh itself", () => {
    const fast = { ...stats, source: { tool: "readStats", refresh: { everyMs: CARD_SOURCE_LIMITS.minEveryMs - 1 } } };
    expect(registry.validate(fast)).toMatchObject({ ok: false, error: expect.stringMatching(/everyMs must be at least 5000/) });
    expect(registry.validate({ ...stats, source: { tool: "" } }).ok).toBe(false);
    expect(registry.validate({ ...stats, source: { tool: "x", input: [] } }).ok).toBe(false);
    expect(registry.validate({ ...stats, source: { tool: "x", refresh: "often" } }).ok).toBe(false);
  });

  it("tells the model the same interval limit it enforces", () => {
    const refresh = (cardSourceSchema as { properties: { refresh: { description: string } } }).properties.refresh;
    expect(refresh.description).toContain(`at least ${CARD_SOURCE_LIMITS.minEveryMs}`);
  });

  it("never previews a half-written source", () => {
    const preview = registry.partial({ kind: "stats", items: [{ label: "Open", value: 1 }], source: {} }) as Record<string, unknown>;
    expect(preview).toBeDefined();
    expect(preview["source"]).toBeUndefined();
  });

  it("reads a card's source", () => {
    expect(getCardSource(stats)).toEqual({ tool: "readStats" });
    expect(getCardSource({ kind: "stats" })).toBeUndefined();
  });
});

describe("card source: authority", () => {
  it("allows a read tool the presets grant", () => {
    expect(authorizeCardSource({ tool: "readStats" }, tools(), observer).ok).toBe(true);
  });

  it("refuses write and confirm tools, and a tool that does not say it only reads", () => {
    for (const name of ["writeStats", "confirmStats", "unsidedStats"]) {
      const verdict = authorizeCardSource({ tool: name }, tools(), observer);
      expect(verdict).toMatchObject({ ok: false, reason: expect.stringMatching(/cannot refresh from it/) });
    }
  });

  it("refuses a tool outside the presets, one a skill allowed, and a denied one", () => {
    expect(authorizeCardSource({ tool: "executorOnly" }, tools(), observer).ok).toBe(false);
    expect(authorizeCardSource({ tool: "executorOnly" }, tools(), { presets: ["observer"], allow: ["executorOnly"] }).ok).toBe(false);
    expect(authorizeCardSource({ tool: "readStats" }, tools(), { presets: ["observer"], deny: ["readStats"] }).ok).toBe(false);
    expect(authorizeCardSource({ tool: "visualize" }, tools(), observer).ok).toBe(false);
  });

  it("checks the input against the tool's schema", () => {
    expect(authorizeCardSource({ tool: "readStats", input: { region: 3 } }, tools(), observer)).toMatchObject({ ok: false, reason: expect.stringMatching(/invalid input/) });
  });
});

describe("card source: runner", () => {
  it("runs the tool and returns its output", async () => {
    const run = createCardSourceRunner({ tools: tools(), resolution: observer });
    await expect(run({ tool: "readStats", input: { region: "eu" } }, { cardId: "c1" })).resolves.toEqual({ state: "done", output: { items: [{ label: "Open", value: 7 }] } });
  });

  it("refuses a write tool without running it", async () => {
    const execute = vi.fn(() => ({}));
    const t = new ToolRegistry();
    t.register(tool("writeStats", "write", execute), ["observer"]);
    const run = createCardSourceRunner({ tools: t, resolution: observer });
    await expect(run({ tool: "writeStats" }, { cardId: "c1" })).resolves.toMatchObject({ state: "refused", failure: "not-permitted" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("reads the grant at each refresh", async () => {
    let resolution: { presets: string[]; deny?: string[] } = observer;
    let clock = 0;
    const run = createCardSourceRunner({ tools: tools(), resolution: () => resolution, now: () => clock });
    expect((await run({ tool: "readStats" }, { cardId: "c1" })).state).toBe("done");
    resolution = { presets: ["observer"], deny: ["readStats"] };
    clock += 10_000;
    expect((await run({ tool: "readStats" }, { cardId: "c1" })).state).toBe("refused");
  });

  it("limits how often one card refreshes, and shares a refresh already in flight", async () => {
    let clock = 0;
    let release: () => void = () => {};
    const execute = vi.fn(() => new Promise((resolve) => (release = () => resolve({ items: [] }))));
    const t = new ToolRegistry();
    t.register(tool("slow", "read", execute), ["observer"]);
    const run = createCardSourceRunner({ tools: t, resolution: observer, now: () => clock });
    const a = run({ tool: "slow" }, { cardId: "c1" });
    const b = run({ tool: "slow" }, { cardId: "c1" });
    expect(b).toBe(a);
    release();
    await a;
    clock += CARD_SOURCE_LIMITS.minGapMs - 1;
    await expect(run({ tool: "slow" }, { cardId: "c1" })).resolves.toMatchObject({ state: "refused", failure: "rate-limited" });
    // Another card is not held back by this one.
    const c = run({ tool: "slow" }, { cardId: "c2" });
    release();
    await expect(c).resolves.toMatchObject({ state: "done" });
    clock += 1;
    const d = run({ tool: "slow" }, { cardId: "c1" });
    release();
    await expect(d).resolves.toMatchObject({ state: "done" });
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it("reports a failed tool with its message", async () => {
    const t = new ToolRegistry();
    t.register(tool("broken", "read", () => { throw new Error("Upstream is down."); }), ["observer"]);
    const run = createCardSourceRunner({ tools: t, resolution: observer });
    await expect(run({ tool: "broken" }, { cardId: "c1" })).resolves.toMatchObject({ state: "failed", message: expect.stringMatching(/Upstream is down/) });
  });
});

describe("card source: applying a result", () => {
  const registry = new CardRegistry(BUILTIN_CARDS);

  it("replaces only the kind's bindable fields, keeping kind and source", () => {
    const result = applyCardSourceOutput(registry, { ...stats, title: "Tickets" } as CardSpec, { items: [{ label: "Open", value: 9 }], title: "Hijacked", kind: "markdown", source: { tool: "writeStats" } });
    expect(result).toEqual({ ok: true, spec: { kind: "stats", title: "Tickets", items: [{ label: "Open", value: 9 }], source: { tool: "readStats" } } });
  });

  it("takes the fields of a card of the same kind the tool attached", () => {
    const output = withCard({ count: 3 }, { kind: "stats", items: [{ label: "Open", value: 3 }] });
    expect(applyCardSourceOutput(registry, stats, output)).toMatchObject({ ok: true, spec: { items: [{ label: "Open", value: 3 }] } });
    expect(applyCardSourceOutput(registry, stats, withCard({}, { kind: "markdown", body: "x" }))).toMatchObject({ ok: false, error: expect.stringMatching(/markdown card, not a stats card/) });
  });

  it("leaves the card alone when the result is not something it can draw", () => {
    expect(applyCardSourceOutput(registry, stats, { items: "seven" })).toMatchObject({ ok: false, error: expect.stringMatching(/stats/) });
    expect(applyCardSourceOutput(registry, stats, { unrelated: 1 })).toMatchObject({ ok: false });
    expect(applyCardSourceOutput(registry, stats, "text")).toMatchObject({ ok: false });
    expect(applyCardSourceOutput(registry, { kind: "markdown", body: "x" } as CardSpec, { body: "y" })).toMatchObject({ ok: false });
  });
});
