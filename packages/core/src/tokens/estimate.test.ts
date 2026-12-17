import { describe, expect, it } from "vitest";
import { createTokenCounter, estimateJsonTokens, estimateTokens } from "./estimate.js";

describe("createTokenCounter", () => {
  const samples = ["", "hello world", "這是一段中文測試文字，包含標點。", "mixed 中英 text with {\"json\": [1, 2, 3]}", "かな と 한글 😀 emoji"];

  it("with no options counts exactly as estimateTokens does", () => {
    const counter = createTokenCounter();
    for (const s of samples) expect(counter(s), s).toBe(estimateTokens(s));
  });

  it("keeps the fixed estimate's numbers", () => {
    // 10 CJK characters: ceil(10 / 1.1 * 1.05) = 10; 37 Latin characters: ceil(37 / 3.7 * 1.05) = 11.
    expect(estimateTokens("中".repeat(10))).toBe(10);
    expect(estimateTokens("a".repeat(37))).toBe(11);
  });

  it("counts Chinese as more tokens when the ratio says so", () => {
    const text = "中".repeat(100);
    const heavy = createTokenCounter({ cjkCharsPerToken: 0.67 });
    expect(heavy(text)).toBeGreaterThan(estimateTokens(text) * 1.5);
    expect(heavy(text)).toBe(Math.ceil((100 / 0.67) * 1.05));
  });

  it("moves the other ratio and the margin independently", () => {
    const counter = createTokenCounter({ otherCharsPerToken: 3.3, margin: 1 });
    expect(counter("a".repeat(33))).toBe(10);
    expect(counter("中".repeat(11))).toBe(10);
  });

  it("counts CJK punctuation with the characters only when asked", () => {
    const text = "，。！？「」".repeat(10);
    const plain = createTokenCounter({ cjkCharsPerToken: 1 });
    const full = createTokenCounter({ cjkCharsPerToken: 1, fullwidth: true });
    expect(full(text)).toBeGreaterThan(plain(text));
    expect(full(text)).toBe(Math.ceil(60 * 1.05));
  });

  it("refuses a ratio that is not a positive number", () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createTokenCounter({ cjkCharsPerToken: bad })).toThrow(RangeError);
      expect(() => createTokenCounter({ otherCharsPerToken: bad })).toThrow(RangeError);
      expect(() => createTokenCounter({ margin: bad })).toThrow(RangeError);
    }
  });

  it("estimateJsonTokens still uses the fixed counter", () => {
    expect(estimateJsonTokens({ a: "中文" })).toBe(estimateTokens('{"a":"中文"}'));
  });
});
