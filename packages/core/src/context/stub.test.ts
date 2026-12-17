import { describe, expect, it } from "vitest";
import { isToolResultStub, stubOldToolResults } from "./stub.js";
import type { Message } from "../content/types.js";

const big = (n = 4_000) => ({ text: "x".repeat(n) });
const ask = (id: string): Message => ({ id, role: "user", parts: [{ type: "text", text: "question" }] });
const step = (i: number, output: unknown = big(), name = "read", failure?: "denied"): Message[] => [
  { id: `a${i}`, role: "assistant", parts: [{ type: "tool-call", callId: `c${i}`, name, input: { i }, status: "done" } as never] },
  { id: `t${i}`, role: "tool", parts: [{ type: "tool-result", callId: `c${i}`, name, output, ...(failure ? { failure } : {}) }] },
];
const run = (steps: number): Message[] => [ask("q"), ...Array.from({ length: steps }, (_, i) => step(i)).flat()];
const output = (m: Message) => (m.parts[0] as { output: unknown }).output;

describe("stubOldToolResults", () => {
  it("stubs big results older than the last 3 steps and leaves the rest whole", () => {
    const messages = run(6);
    const out = stubOldToolResults(messages);
    const results = out.filter((m) => m.role === "tool");
    expect(results.map((m) => isToolResultStub(output(m)))).toEqual([true, true, true, false, false, false]);
    const stub = output(results[0]!) as { stub: true; note: string; head: string };
    expect(stub.note).toContain("read");
    expect(stub.note).toContain("4,");
    expect(stub.head.length).toBeLessThanOrEqual(501);
    expect(stub.head.startsWith("{")).toBe(true);
  });

  it("returns the same array, and does not touch the input, when nothing qualifies", () => {
    const few = run(3);
    expect(stubOldToolResults(few)).toBe(few);
    const small = [ask("q"), ...Array.from({ length: 6 }, (_, i) => step(i, { ok: true })).flat()];
    expect(stubOldToolResults(small)).toBe(small);

    const messages = run(6);
    const before = JSON.stringify(messages);
    stubOldToolResults(messages);
    expect(JSON.stringify(messages)).toBe(before);
  });

  it("never stubs a failed result, a stub, or a user message", () => {
    const messages = [ask("q"), ...step(0, big(), "read", "denied"), ...[1, 2, 3, 4].flatMap((i) => step(i, { stub: true, note: "n", head: "" }))];
    expect(stubOldToolResults(messages)).toBe(messages);
  });

  it("stubs only the tools it is told to", () => {
    const messages = run(6);
    const none = stubOldToolResults(messages, { tools: ["search"] });
    expect(none).toBe(messages);
    const some = stubOldToolResults(messages, { tools: ["read"] });
    expect(some).not.toBe(messages);
    const byOutput = stubOldToolResults(messages, { tools: (_name, out) => (out as { text: string }).text.length > 10_000 });
    expect(byOutput).toBe(messages);
  });

  it("takes its thresholds and its words from the options", () => {
    const messages = run(4);
    const out = stubOldToolResults(messages, { keepSteps: 1, minChars: 100, headChars: 0, note: ({ name, chars }) => `${name}:${chars}` });
    const results = out.filter((m) => m.role === "tool");
    expect(output(results[0]!)).toEqual({ stub: true, note: expect.stringMatching(/^read:\d+$/), head: "" });
    expect(isToolResultStub(output(results[3]!))).toBe(false);
    // keepSteps 0 stubs every big result.
    const all = stubOldToolResults(messages, { keepSteps: 0 }).filter((m) => m.role === "tool");
    expect(all.every((m) => isToolResultStub(output(m)))).toBe(true);
  });

  it("is idempotent", () => {
    const once = stubOldToolResults(run(6));
    expect(stubOldToolResults(once)).toBe(once);
  });
});
