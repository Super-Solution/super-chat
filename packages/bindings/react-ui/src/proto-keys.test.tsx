// A name that comes from the model is looked up in tables of our own. "constructor" or "__proto__" must find nothing,
// not Object's own members: a card kind that resolved to `Object` crashed the render.

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { highlightCode } from "@supersolutions/super-chat-ui-core";
import { CardRenderer } from "./renderer-registry.js";

const names = ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"];

describe("names that are Object.prototype members", () => {
  it.each(names)("a card of kind %s is an unrendered card, not a crash", (kind) => {
    const html = renderToStaticMarkup(<CardRenderer card={{ id: "c", spec: { kind } } as never} />);
    expect(html).toContain("sc-");
  });
  it.each(names)("a code fence in language %s stays plain text", (lang) => {
    expect(highlightCode("x = 1", lang)).toBeUndefined();
  });
});
