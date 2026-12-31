import { describe, expect, it, vi } from "vitest";
vi.mock("react-native", () => ({}));
vi.mock("./theme.js", () => ({ useChatLayout: () => ({}) }));
const { quoteOf, sentencesOf } = await import("./quote.js");

describe("picking sentences", () => {
  it("splits an answer the way it reads, without Markdown marks", () => {
    const answer = "## Result\nRevenue rose 3.5%. **Costs** fell.\n- 營收成長。費用下降！\n```\n| a |\n|---|\nSee [the sheet](ref:card?1) for more";
    expect(sentencesOf(answer).map((s) => s.text)).toEqual(["Result", "Revenue rose 3.5%.", "Costs fell.", "營收成長。", "費用下降！", "| a |", "See the sheet for more"]);
  });

  it("joins neighbours and marks what was skipped", () => {
    const sentences = sentencesOf("One. Two. Three.\n四。五。");
    expect(quoteOf(sentences, new Set([0, 1]))).toBe("One. Two.");
    expect(quoteOf(sentences, new Set([0, 2]))).toBe("One. … Three.");
    expect(quoteOf(sentences, new Set([2, 3, 4]))).toBe("Three.\n四。五。");
  });
});
