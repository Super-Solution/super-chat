// Test-only: a deterministic "semantic" embedder. Each dimension is a concept; a text's vector
// counts the words it has from each concept, so texts about the same thing are close without
// sharing a word. Not exported from the package.

import type { Embedder } from "./embedding.js";

export const CONCEPTS: Record<string, readonly string[]> = {
  food: ["cook", "cooking", "dinner", "recipe", "vegetarian", "meat", "peanuts", "allergic", "eat", "lunch", "食物", "晚餐", "素食"],
  code: ["typescript", "python", "bug", "compile", "deploy", "code", "function", "程式"],
  travel: ["flight", "trip", "tokyo", "hotel", "visa", "travel", "旅行", "機票"],
  family: ["daughter", "son", "kids", "school", "wife", "family"],
};
const DIMS = Object.keys(CONCEPTS);

export function conceptVector(text: string): number[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  // A small constant keeps every vector non-zero, so cosine is defined.
  return DIMS.map((d) => 0.01 + words.filter((w) => CONCEPTS[d]!.some((c) => w === c || w.includes(c))).length);
}

export type FakeEmbedder = Embedder & { calls: string[][]; fail: boolean };

export function fakeEmbedder(id = "fake:concepts"): FakeEmbedder {
  const self: FakeEmbedder = {
    id,
    calls: [],
    fail: false,
    async embed(texts) {
      self.calls.push([...texts]);
      if (self.fail) throw new Error("embeddings down");
      return texts.map(conceptVector);
    },
  };
  return self;
}
