import { describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown.js";

const table = (cell: string) => renderMarkdown(`| a |\n| - |\n| ${cell} |`);
const td = (cell: string) => /<td>([\s\S]*?)<\/td>/.exec(table(cell))![1];

describe("<br> in a table cell", () => {
  it("is a line break, in any of its spellings", () => {
    expect(td("one<br>two <br/> three<BR />four")).toBe("one<br/> two <br/>  three<br/> four");
    expect(td("**one<br>two**")).toBe("<strong>one<br/> two</strong>");
  });

  it("is dropped at an edge, where it would only draw an empty line", () => {
    expect(td("<br>one<br><br/>")).toBe("one");
  });

  it("stays text in code, with attributes, and outside tables", () => {
    expect(td("`<br>` tag")).toBe("<code>&lt;br&gt;</code> tag");
    expect(td("a<br class=x>b")).toContain("&lt;br class=x&gt;");
    expect(td("a &lt;br&gt; b")).toContain("&lt;br&gt;");
    expect(renderMarkdown("one<br>two")).toContain("one&lt;br&gt;two");
  });

  it("lets no other markup through", () => {
    expect(td("a<br><img src=x onerror=alert(1)>")).not.toContain("<img");
  });
});
