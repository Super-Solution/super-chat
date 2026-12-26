import { describe, expect, it } from "vitest";
import { chunkText } from "./chunk.js";
import { createRetrievalSource, createKeywordRetriever } from "./retrieval.js";
import { createVectorRetriever } from "./vector.js";

describe("chunkText", () => {
  it("packs paragraphs and names the ones each chunk covers", () => {
    expect(chunkText("One.\r\n\r\nTwo.\n\n\nThree is longer.", { maxChars: 12 })).toEqual([
      { text: "One.\n\nTwo.", locator: "¶1–¶2" },
      { text: "Three is", locator: "¶3" },
      { text: "longer.", locator: "¶3" },
    ]);
  });

  it("keeps the caller's places, in the caller's words", () => {
    const pages = [{ text: "甲方應付款。", at: 1 }, { text: "  ", at: 2 }, { text: "乙方應交付。", at: 3 }];
    expect(chunkText(pages, { locator: (a, b) => (a === b ? `第 ${a} 頁` : `第 ${a}–${b} 頁`) })).toEqual([
      { text: "甲方應付款。\n\n乙方應交付。", locator: "第 1–3 頁" },
    ]);
    expect(chunkText(pages, { maxChars: 8 }).map((c) => c.locator)).toEqual(["1", "3"]);
  });

  it("cuts after a sentence, not inside a number, and never past the limit", () => {
    const text = "Pi is 3.14 today. 第一句。第二句！\n".repeat(40) + "x".repeat(130);
    const chunks = chunkText(text, { maxChars: 50 });
    expect(chunks.every((c) => c.text.length <= 50)).toBe(true);
    expect(chunks.some((c) => /3\.$/.test(c.text))).toBe(false);
    expect(chunks.map((c) => c.text).join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
  });

  it("does not split a surrogate pair, drops control characters and refuses a bad limit", () => {
    expect(chunkText("a𠀋𠀋", { maxChars: 2 }).map((c) => c.text)).toEqual(["a", "𠀋", "𠀋"]);
    expect(chunkText("a\u0000b")[0]!.text).toBe("ab");
    expect(chunkText("")).toEqual([]);
    expect(() => chunkText("a", { maxChars: 1 })).toThrow(RangeError);
  });

  it("carries the locator through both retrievers into the evidence layer", async () => {
    const vector = createVectorRetriever({ embedder: { embed: async (texts) => texts.map(() => [1]) }, chunk: chunkText });
    await vector.add([{ id: "lease", text: "Rent is due monthly.", title: "Lease" }]);
    expect((await vector.retrieve("rent"))[0]).toMatchObject({ locator: "¶1", title: "Lease" });

    const keyword = createKeywordRetriever([{ id: "lease", text: "Rent is due monthly.", title: "Lease", source: "a.pdf", locator: "p. 4" }]);
    const built = await createRetrievalSource(keyword).run({ messages: [], query: "when is rent due", vars: {} });
    expect(built.layers![0]!.text).toContain("[1] Lease (a.pdf, p. 4)");
  });
});
