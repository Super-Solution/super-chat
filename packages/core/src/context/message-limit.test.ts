import { describe, expect, it } from "vitest";
import { fitToMessageLimit, lastUserMessage, wireMessageCount } from "./message-limit.js";
import type { Message } from "../content/types.js";

const ask = (id: string, text = "question"): Message => ({ id, role: "user", parts: [{ type: "text", text }] });
// One assistant step that called `n` tools: 1 + n wire messages.
const step = (i: number, n = 2): Message[] => [
  { id: `a${i}`, role: "assistant", parts: Array.from({ length: n }, (_, k) => ({ type: "tool-call", callId: `c${i}.${k}`, name: "t", input: {}, status: "done" }) as never) },
  { id: `t${i}`, role: "tool", parts: Array.from({ length: n }, (_, k) => ({ type: "tool-result", callId: `c${i}.${k}`, name: "t", output: { k } })) },
];
const ids = (ms: readonly Message[]) => ms.map((m) => m.id);

describe("wireMessageCount", () => {
  it("counts one per message with content and one per tool result", () => {
    expect(wireMessageCount(ask("q"))).toBe(1);
    expect(wireMessageCount(step(0, 3)[0]!)).toBe(1);
    expect(wireMessageCount(step(0, 3)[1]!)).toBe(3);
    expect(wireMessageCount({ id: "e", role: "assistant", parts: [{ type: "text", text: "" }] })).toBe(0);
    expect(wireMessageCount({ id: "r", role: "assistant", parts: [{ type: "reasoning", text: "hmm" }] })).toBe(0);
  });
});

describe("fitToMessageLimit", () => {
  const long = [ask("q"), ...[0, 1, 2, 3, 4].flatMap((i) => step(i))]; // 1 + 5 * 3 = 16 wire messages

  it("returns the same array when everything fits", () => {
    expect(fitToMessageLimit(long, 16)).toBe(long);
    expect(fitToMessageLimit(long, 100)).toBe(long);
  });

  it("leaves out the oldest whole steps", () => {
    const out = fitToMessageLimit(long, 9);
    expect(ids(out)).toEqual(["a2", "t2", "a3", "t3", "a4", "t4"]);
    expect(out.reduce((n, m) => n + wireMessageCount(m), 0)).toBeLessThanOrEqual(9);
  });

  it("keeps the pinned question where it is and counts it", () => {
    const keep = long[0]!;
    const out = fitToMessageLimit(long, 9, { keep });
    expect(ids(out)).toEqual(["q", "a3", "t3", "a4", "t4"]);
    expect(out.reduce((n, m) => n + wireMessageCount(m), 0)).toBeLessThanOrEqual(9);
  });

  it("never begins with a tool answer whose step was cut", () => {
    // Room for 5: the last step (3) and the tool answers of the one before (2), whose assistant message does not fit.
    const out = fitToMessageLimit(long, 5);
    expect(ids(out)).toEqual(["a4", "t4"]);
  });

  it("takes a count from the host", () => {
    // One each: room for 3 messages, t3 first among them, so it goes too.
    expect(ids(fitToMessageLimit(long, 3, { count: () => 1 }))).toEqual(["a4", "t4"]);
  });
});

describe("lastUserMessage", () => {
  it("is the last message the person wrote", () => {
    const a = ask("a");
    const b = ask("b");
    expect(lastUserMessage([a, ...step(0), b, ...step(1)])).toBe(b);
    expect(lastUserMessage(step(0))).toBeUndefined();
  });
});
