import { describe, expect, it } from "vitest";
import { createEgressGuard, egressRules, foldFullWidth, withEgressGuard, type EgressEvent, type EgressRule } from "./egress.js";
import type { ToolDefinition, ToolExecutionContext } from "./types.js";

const phone: EgressRule = { kind: "phone", action: "redact", find: /\b0\d{2}-\d{3}-\d{3}\b/g };
const guard = createEgressGuard({ rules: [egressRules.email, egressRules.url, phone, egressRules.longNumber], maxChars: 60 });

describe("createEgressGuard", () => {
  it("lets a plain question through untouched", () => {
    expect(guard("How long may a landlord keep a deposit after a lease ends?")).toEqual({ ok: true, text: "How long may a landlord keep a deposit after a lease ends?", changed: false, removed: [] });
  });

  it("removes what a redact rule finds and says only the kind and the count", () => {
    const r = guard("call 091-234-567 about late fees 091-234-568");
    expect(r).toEqual({ ok: true, text: "call about late fees", changed: true, removed: [{ kind: "phone", count: 2 }] });
  });

  it("removes long digit runs, hyphens and spaces inside allowed", () => {
    expect(guard("transfer to 123-4567-8901-23 refund")).toMatchObject({ ok: true, text: "transfer to refund", removed: [{ kind: "long_number", count: 1 }] });
  });

  it("keeps short numbers such as a year or an article", () => {
    expect(guard("section 184 and the 2024 amendment")).toMatchObject({ ok: true, changed: false });
  });

  it("folds full-width letters and digits before the rules run, and what leaves is the folded text", () => {
    expect(guard("電話０９１－２３４－５６７ 滯納")).toMatchObject({ ok: true, text: "電話 滯納", removed: [{ kind: "phone", count: 1 }] });
    expect(foldFullWidth("Ａｂ１，２。")).toBe("Ab1，2。");
  });

  it("refuses an email address outright, whatever else is in the text", () => {
    // The domain of an address is a link to the url rule too, so both kinds are named.
    expect(guard("write to a.b@example.com about rent")).toEqual({ ok: false, reason: "blocked", kinds: ["email", "url"] });
    expect(guard("write to a.b ＠ example.com")).toEqual({ ok: false, reason: "blocked", kinds: ["email", "url"] });
  });

  it("refuses links and names every refusing kind it found", () => {
    expect(guard("see https://example.com/x")).toEqual({ ok: false, reason: "blocked", kinds: ["url"] });
    expect(guard("mail me@example.org or see www.example.org")).toEqual({ ok: false, reason: "blocked", kinds: ["email", "url"] });
    expect(guard("read example.com/terms")).toEqual({ ok: false, reason: "blocked", kinds: ["url"] });
  });

  it("refuses an empty or too long text instead of cutting it", () => {
    expect(guard("   ")).toEqual({ ok: false, reason: "empty", kinds: [] });
    expect(guard("x".repeat(61))).toEqual({ ok: false, reason: "too_long", kinds: [] });
    expect(guard("x".repeat(60))).toMatchObject({ ok: true });
    // characters, not UTF-16 units
    expect(createEgressGuard({ rules: [], maxChars: 3 })("𠮷野家")).toMatchObject({ ok: true });
  });

  it("refuses when nothing is left once details are removed", () => {
    expect(guard("091-234-567")).toEqual({ ok: false, reason: "nothing_left", kinds: [] });
    expect(createEgressGuard({ rules: [phone], minRemaining: 10 })("rent 091-234-567")).toMatchObject({ ok: false, reason: "nothing_left" });
  });

  it("runs redact rules in order, each on what the one before left", () => {
    const strip: EgressRule = { kind: "secret", action: "redact", find: (t) => [...t.matchAll(/token:\w+/g)].map((m) => [m.index!, m.index! + m[0].length] as const) };
    const g = createEgressGuard({ rules: [strip, { kind: "word", action: "redact", find: /secret/ }] });
    expect(g("a token:abc b secret c")).toMatchObject({ text: "a b c", removed: [{ kind: "secret", count: 1 }, { kind: "word", count: 1 }] });
  });

  it("counts overlapping finds once", () => {
    const g = createEgressGuard({ rules: [{ kind: "span", action: "redact", find: () => [[2, 6], [4, 8], [3, 5]] }] });
    expect(g("abcdefghij klm")).toMatchObject({ text: "ab ij klm", removed: [{ kind: "span", count: 1 }] });
  });

  it("ignores a function's ranges that do not fit the text, and empty matches", () => {
    const g = createEgressGuard({ rules: [{ kind: "bad", action: "redact", find: () => [[-1, 2], [3, 3], [1, 99], [1.5, 2]] }, { kind: "empty", action: "redact", find: /x*/ }] });
    expect(g("hello")).toMatchObject({ ok: true, text: "hello", changed: false });
  });

  it("is not stateful across calls, whatever the pattern's flags", () => {
    const g = createEgressGuard({ rules: [{ kind: "digits", action: "redact", find: /\d+/g }, { kind: "sticky", action: "refuse", find: /BAD/g }] });
    expect(g("a 12 b")).toMatchObject({ text: "a b" });
    expect(g("a 12 b")).toMatchObject({ text: "a b" });
    expect(g("BAD BAD")).toMatchObject({ ok: false });
    expect(g("BAD BAD")).toMatchObject({ ok: false });
  });

  it("can skip folding", () => {
    const g = createEgressGuard({ rules: [phone], fold: false });
    expect(g("電話０９１-２３４-５６７ 滯納")).toMatchObject({ text: "電話０９１-２３４-５６７ 滯納" });
  });

  it("rejects bad rules when it is built", () => {
    expect(() => createEgressGuard({ rules: [{ kind: "Bad Kind", action: "redact", find: /x/ }] })).toThrow(/kind/);
    expect(() => createEgressGuard({ rules: [{ kind: "a", action: "drop" as never, find: /x/ }] })).toThrow(/action/);
    expect(() => createEgressGuard({ rules: [phone, phone] })).toThrow(/share/);
  });

  // The limits of a heuristic, pinned so they cannot be forgotten.
  it("KNOWN MISS: a bare name in prose passes", () => {
    expect(guard("Mr Chen stole the money")).toMatchObject({ ok: true, changed: false });
  });
  it("KNOWN MISS: a short account number passes", () => {
    expect(guard("account 1234567 was closed")).toMatchObject({ ok: true, changed: false });
  });
  it("KNOWN MISS: a domain on an uncommon suffix passes", () => {
    expect(guard("see acme.example now")).toMatchObject({ ok: true, changed: false });
  });
  it("KNOWN MISS: a spelled-out address passes", () => {
    expect(guard("he lives at dot com at gmail")).toMatchObject({ ok: true, changed: false });
  });
});

describe("withEgressGuard", () => {
  const ctx = { vars: {}, callId: "c1" } as ToolExecutionContext;
  const search = (seen: unknown[]): ToolDefinition => ({
    name: "web_search",
    description: "search",
    inputSchema: { type: "object", properties: { query: { type: "string" }, terms: { type: "array", items: { type: "string" } }, limit: { type: "number" } } },
    execute: (input) => {
      seen.push(input);
      return { output: "ok" };
    },
  });

  it("hands the cleaned text to the tool and leaves other fields alone", async () => {
    const seen: unknown[] = [];
    const events: EgressEvent[] = [];
    const tool = withEgressGuard(search(seen), { guard, fields: ["query", "terms"], onCheck: (e) => events.push(e) });
    expect(await tool.execute!({ query: "late fees 091-234-567", terms: ["a b", "091-234-568 c"], limit: 5 }, ctx)).toEqual({ output: "ok" });
    expect(seen).toEqual([{ query: "late fees", terms: ["a b", "c"], limit: 5 }]);
    expect(events).toEqual([
      { tool: "web_search", callId: "c1", field: "query", ok: true, removed: [{ kind: "phone", count: 1 }] },
      { tool: "web_search", callId: "c1", field: "terms", ok: true, removed: [{ kind: "phone", count: 1 }] },
    ]);
  });

  it("does not run the tool when a field is refused, and the model is told which field and why", async () => {
    const seen: unknown[] = [];
    const events: EgressEvent[] = [];
    const tool = withEgressGuard(search(seen), { guard, fields: ["query"], onCheck: (e) => events.push(e) });
    const result = (await tool.execute!({ query: "mail a@b.com" }, ctx)) as { output: { error: string; reason: string }; failure: string };
    expect(seen).toEqual([]);
    expect(result.failure).toBe("denied");
    expect(result.output.reason).toBe("blocked");
    expect(result.output.error).toContain("`query`");
    expect(result.output.error).toContain("Nothing was sent");
    expect(JSON.stringify(result)).not.toContain("a@b.com");
    expect(events).toEqual([{ tool: "web_search", callId: "c1", field: "query", ok: false, reason: "blocked", kinds: ["email", "url"] }]);
  });

  it("never puts the text in an audit event", async () => {
    const events: EgressEvent[] = [];
    const tool = withEgressGuard(search([]), { guard, fields: ["query"], onCheck: (e) => events.push(e) });
    await tool.execute!({ query: "091-234-567 and a@b.com" }, ctx);
    expect(JSON.stringify(events)).not.toMatch(/091|a@b/);
  });

  it("passes a missing field and a non-text field through to the tool's own checks", async () => {
    const seen: unknown[] = [];
    const tool = withEgressGuard(search(seen), { guard, fields: ["query", "terms"] });
    await tool.execute!({ limit: 1 }, ctx);
    await tool.execute!({ query: 7, terms: ["ok", 3] }, ctx);
    expect(seen).toEqual([{ limit: 1 }, { query: 7, terms: ["ok", 3] }]);
  });

  it("keeps the tool's other properties and refuses a tool the host runs", () => {
    const tool = withEgressGuard({ ...search([]), side: "read" }, { guard, fields: ["query"] });
    expect(tool.name).toBe("web_search");
    expect(tool.side).toBe("read");
    expect(() => withEgressGuard({ name: "pick_file", description: "x", inputSchema: { type: "object" } }, { guard, fields: ["q"] })).toThrow(/no execute/);
  });
});
