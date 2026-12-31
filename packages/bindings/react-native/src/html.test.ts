import { describe, expect, it } from "vitest";
import { renderMarkdown } from "@supersolutions/super-chat-ui-core";
import { findTag, parseHtmlTree, textOf, type HtmlElement, type HtmlNode } from "./html.js";

const tags = (nodes: HtmlNode[]): string[] => nodes.flatMap((node) => (typeof node === "string" ? [] : [node.tag, ...tags(node.children)]));

describe("parseHtmlTree on what renderMarkdown writes", () => {
  it("keeps the structure of headings, emphasis, lists, links and tables", () => {
    const tree = parseHtmlTree(renderMarkdown("# Title\n\n**bold** and [a link](https://example.com)\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |"));
    expect(tags(tree)).toEqual(expect.arrayContaining(["h2", "strong", "a", "ul", "li", "table", "th", "td"]));
  });

  it("gives back the words of a code block as they were typed", () => {
    const [block] = parseHtmlTree(renderMarkdown("```ts\nconst a = 1 < 2 && \"x\";\n```")) as HtmlElement[];
    expect(textOf(findTag(block!, "code")!)).toBe('const a = 1 < 2 && "x";');
  });

  it("leaves markup typed by the model as text", () => {
    const tree = parseHtmlTree(renderMarkdown("<script>alert(1)</script> &amp; co"));
    expect(tags(tree)).toEqual(["p"]);
    expect(textOf(tree[0]!)).toBe("<script>alert(1)</script> & co");
  });
});
