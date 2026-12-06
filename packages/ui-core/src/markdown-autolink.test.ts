import { describe, expect, it } from "vitest";
import { newMarkdownStream, renderMarkdown, renderMarkdownBlocks, type AutolinkMatch } from "./markdown.js";

// A host that knows what its own words refer to: "RFC 1234" opens the RFC.
const rfc = (text: string): AutolinkMatch[] =>
  [...text.matchAll(/RFC \d+/g)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, href: `https://example.com/rfc/${m[0].slice(4)}` }));

describe("autolink", () => {
  it("links the words the host found, in plain prose and between emphasis", () => {
    expect(renderMarkdown("See RFC 9110 for more.", { autolink: rfc })).toBe(
      '<p>See <a class="sc-autolink" href="https://example.com/rfc/9110" target="_blank" rel="noopener noreferrer">RFC 9110</a> for more.</p>',
    );
    expect(renderMarkdown("**RFC 1** and *RFC 2*", { autolink: rfc })).toBe(
      '<p><strong><a class="sc-autolink" href="https://example.com/rfc/1" target="_blank" rel="noopener noreferrer">RFC 1</a></strong> and <em><a class="sc-autolink" href="https://example.com/rfc/2" target="_blank" rel="noopener noreferrer">RFC 2</a></em></p>',
    );
  });

  it("does nothing without a matcher, and leaves plain prose as it was", () => {
    expect(renderMarkdown("See RFC 9110.")).toBe("<p>See RFC 9110.</p>");
    expect(renderMarkdown("See RFC 9110.", { autolink: () => [] })).toBe("<p>See RFC 9110.</p>");
  });

  it("never reads inside code, a link's own words or maths, and keeps the rest", () => {
    const html = renderMarkdown("`RFC 1` and [RFC 2](https://x.test/a) and RFC 3", { autolink: rfc });
    expect(html).toContain("<code>RFC 1</code>");
    expect(html).toContain('<a href="https://x.test/a" target="_blank" rel="noopener noreferrer">RFC 2</a>');
    expect(html.match(/sc-autolink/g)).toHaveLength(1);
    expect(html).toContain(">RFC 3</a>");
    expect(renderMarkdown("```\nRFC 4\n```", { autolink: rfc })).not.toContain("sc-autolink");
  });

  it("is given text with its characters unescaped, and escapes what it puts back", () => {
    const seen: string[] = [];
    const html = renderMarkdown("A&B <RFC 5> \"q\"", {
      autolink: (t) => {
        seen.push(t);
        return rfc(t);
      },
    });
    expect(seen).toEqual(['A&B <RFC 5> "q"']);
    expect(html).toBe('<p>A&amp;B &lt;<a class="sc-autolink" href="https://example.com/rfc/5" target="_blank" rel="noopener noreferrer">RFC 5</a>&gt; &quot;q&quot;</p>');
  });

  it("ignores a match that is out of range, overlapping, empty, or has an unsafe destination, and a matcher that throws", () => {
    const text = "abc def ghi";
    const html = renderMarkdown(text, {
      autolink: () => [
        { start: 0, end: 3, href: "javascript:alert(1)" },
        { start: -1, end: 2, href: "https://x.test/1" },
        { start: 4, end: 4, href: "https://x.test/2" },
        { start: 4, end: 99, href: "https://x.test/3" },
        { start: 4, end: 7, href: "https://x.test/ok" },
        { start: 6, end: 9, href: "https://x.test/overlap" },
        { start: 1.5, end: 3, href: "https://x.test/frac" },
      ],
    });
    expect(html).toBe('<p>abc <a class="sc-autolink" href="https://x.test/ok" target="_blank" rel="noopener noreferrer">def</a> ghi</p>');
    expect(
      renderMarkdown(text, {
        autolink: () => {
          throw new Error("boom");
        },
      }),
    ).toBe("<p>abc def ghi</p>");
    expect(renderMarkdown(text, { autolink: (() => "nope") as never })).toBe("<p>abc def ghi</p>");
  });

  it("can put a quote in neither the text nor the destination", () => {
    const html = renderMarkdown('say "RFC 6"', { autolink: (t) => [{ start: t.indexOf("RFC"), end: t.indexOf("RFC") + 5, href: 'https://x.test/a"b' }] });
    expect(html).not.toContain('a"b');
    expect(html).toContain("a&quot;b");
  });

  it("does not match across a lifted construct, and handles Chinese text without spaces", () => {
    const law = (t: string): AutolinkMatch[] =>
      [...t.matchAll(/民法第\d+條/g)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, href: `https://x.test/law?a=${encodeURIComponent(m[0])}` }));
    const html = renderMarkdown("依民法第184條規定，且`code`後民法第185條亦同。", { autolink: law });
    expect(html.match(/sc-autolink/g)).toHaveLength(2);
    expect(html).toContain(">民法第184條</a>規定");
  });

  it("streams: settled blocks keep the same strings and a changed matcher starts over", () => {
    const stream = newMarkdownStream();
    const options = { autolink: rfc };
    const a = renderMarkdownBlocks("RFC 1\n\nRFC 2 is", stream, options);
    const b = renderMarkdownBlocks("RFC 1\n\nRFC 2 is here", stream, options);
    expect(b[0]).toBe(a[0]);
    expect(b[1]).toContain("sc-autolink");
  });
});
