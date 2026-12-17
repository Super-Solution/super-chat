import { describe, expect, it } from "vitest";
import { FEEDBACK_NOTE_LIMIT, normalizeFeedback } from "./feedback.js";

describe("normalizeFeedback", () => {
  it("an up verdict carries nothing else", () => {
    expect(normalizeFeedback("up", { reasons: ["wrong"], note: "x", share: true })).toEqual({ value: "up", reasons: [], note: "", share: false });
  });

  it("keeps the reasons the host offered, once each, in the order picked", () => {
    expect(normalizeFeedback("down", { reasons: ["b", "a", "b", "zzz", ""] }, ["a", "b", "c"])).toEqual({ value: "down", reasons: ["b", "a"], note: "", share: false });
  });

  it("trusts any key when the host gave no list", () => {
    expect(normalizeFeedback("down", { reasons: ["x", "y"] }).reasons).toEqual(["x", "y"]);
  });

  it("trims the note and cuts it by characters, not UTF-16 units", () => {
    expect(normalizeFeedback("down", { note: "  hello  " }).note).toBe("hello");
    const long = "𠮷".repeat(FEEDBACK_NOTE_LIMIT + 5);
    expect(Array.from(normalizeFeedback("down", { note: long }).note)).toHaveLength(FEEDBACK_NOTE_LIMIT);
  });

  it("share is true only when it is exactly true", () => {
    expect(normalizeFeedback("down", { share: true }).share).toBe(true);
    expect(normalizeFeedback("down", { share: "yes" as never }).share).toBe(false);
    expect(normalizeFeedback("down", {}).share).toBe(false);
    expect(normalizeFeedback("down").share).toBe(false);
  });

  it("ignores values of the wrong type", () => {
    expect(normalizeFeedback("down", { reasons: [1, null, "a"] as never, note: 5 as never }, ["a"])).toEqual({ value: "down", reasons: ["a"], note: "", share: false });
  });
});
