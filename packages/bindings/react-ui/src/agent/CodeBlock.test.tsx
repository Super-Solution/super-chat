import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CodeBlock } from "./CodeBlock.js";

describe("CodeBlock", () => {
  it("its body takes focus, so a line wider than the block can be scrolled by keyboard", () => {
    const html = renderToString(<CodeBlock code={"const a = 1;\n" + "x".repeat(200)} lang="ts" />);
    expect(html).toMatch(/class="sc-code__body"[^>]*tabindex="0"|tabindex="0"[^>]*class="sc-code__body/);
  });
});
