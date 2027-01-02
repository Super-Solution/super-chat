import { describe, expect, it } from "vitest";
import { createMemoryMemoryStore, userMessage, assistantMessage } from "@supersolutions/super-harness-core";
import { createDemoMemoryExtractor, demoFacts } from "./demo-memory";

describe("the playground's scripted memory extractor", () => {
  it("proposes a fact for a few plain patterns and nothing otherwise", () => {
    expect(demoFacts("user: By the way, I live in New Taipei and like tea.")).toEqual([{ key: "home-city", value: "Lives in New Taipei." }]);
    expect(demoFacts("user: I work at Acme Labs.")).toEqual([{ key: "workplace", value: "Works at Acme Labs." }]);
    expect(demoFacts("user: I'm an engineer, hi")).toEqual([{ key: "about-me", value: "Is an engineer." }]);
    expect(demoFacts("user: 我住在台北")).toEqual([{ key: "home-city", value: "住在台北。" }]);
    expect(demoFacts("user: what is a funnel?")).toEqual([]);
  });

  it("queues the fact through the real adapter and extractor", async () => {
    const store = createMemoryMemoryStore();
    const extractor = createDemoMemoryExtractor(store);
    extractor.afterTurn({ messages: [userMessage("By the way, I live in Taipei."), assistantMessage("Noted.")] });
    await extractor.idle();
    expect(extractor.suggestions.list()).toEqual([expect.objectContaining({ key: "home-city", value: "Lives in Taipei." })]);
    expect(await store.list()).toEqual([]);
  });
});
