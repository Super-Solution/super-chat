import { describe, expect, it } from "vitest";
import { atxHeading, renderMarkdown } from "./markdown.js";

// The heading and URL-tail rules were regexes that backtrack without end on a long run of one character
// (`# a` + 20 000 spaces took minutes). They are plain loops now; these tests keep them the same rules.
const OLD_ATX = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;

describe("atxHeading", () => {
  it("answers exactly like the single regex it replaced, for every short string over the interesting characters", () => {
    const alphabet = [" ", "#", "a", "\t", " ", "\r", " ", "﻿"];
    let checked = 0;
    const walk = (prefix: string, depth: number) => {
      const old = OLD_ATX.exec(prefix);
      const now = atxHeading(prefix);
      expect(now === null ? null : [now.hashes, now.text]).toEqual(old ? [old[1]!.length, old[2]] : null);
      checked += 1;
      if (depth === 0) return;
      for (const c of alphabet) walk(prefix + c, depth - 1);
    };
    walk("", 6);
    expect(checked).toBeGreaterThan(299_000);
  });

  it("answers exactly like it on random longer lines", () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1664525 + 1013904223) >>> 0) % n);
    const alphabet = [" ", " ", "#", "#", "a", "b", "\t", " ", "\r", " ", " ", "　", "!"];
    for (let i = 0; i < 20_000; i++) {
      const line = Array.from({ length: rnd(40) }, () => alphabet[rnd(alphabet.length)]!).join("");
      const old = OLD_ATX.exec(line);
      const now = atxHeading(line);
      expect(now === null ? null : [now.hashes, now.text]).toEqual(old ? [old[1]!.length, old[2]] : null);
    }
  });
});

describe("renderMarkdown on long runs of one character", () => {
  const budgetMs = 1000;
  const fast = (md: string) => {
    const start = Date.now();
    renderMarkdown(md);
    expect(Date.now() - start).toBeLessThan(budgetMs);
  };
  it("a heading with 200,000 spaces inside", () => fast("# a" + " ".repeat(200_000) + "b"));
  it("a heading with 200,000 trailing spaces and hashes", () => fast("# a" + " #".repeat(100_000) + " ".repeat(100_000)));
  it("a heading with a line terminator and a long line", () => fast("# a " + " ".repeat(200_000) + "b"));
  it("a URL followed by 200,000 dots or sentence marks", () => {
    fast("see http://a" + ".".repeat(200_000) + "x");
    fast("see http://a" + "!?".repeat(100_000) + "x");
  });
  it("a deep run of nested list items", () => fast(Array.from({ length: 800 }, (_, i) => " ".repeat(i * 2) + "- x").join("\n")));
  it("still cuts the punctuation off the end of a URL, and keeps it in the middle", () => {
    expect(renderMarkdown("go to https://example.com/a.b, now")).toContain('href="https://example.com/a.b"');
    expect(renderMarkdown("go to https://example.com/a.b?!.")).toContain('href="https://example.com/a.b"');
    expect(renderMarkdown("**https://example.com/x**")).toContain('href="https://example.com/x"');
  });
});
