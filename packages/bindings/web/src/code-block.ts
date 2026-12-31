// A block of code: a filename bar, line numbers, copy, and download when it has a name to save under.

import type { Labels } from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "./dom.js";
import { button, copyText, download } from "./card.js";

/** Rows beyond this wait behind "Show all": nobody scrolled to them yet. */
const LINES_AT = 500;

export type CodeBlockProps = {
  code: string;
  /** Shown in the header. A filename reads better than a bare language tag. */
  lang?: string;
  filename?: string;
  /** Hide the gutter for short one-liners. */
  lineNumbers?: boolean;
  /** 1-based lines to tint. */
  highlight?: readonly number[];
  /** Name to save as, extension included. Without it only Copy is offered. */
  downloadName?: string;
};

export const codeBlock = view<CodeBlockProps & { labels: Labels; key?: string | number }, { copied: boolean; all: boolean; timer?: ReturnType<typeof setTimeout> }>({
  state: () => ({ copied: false, all: false }),
  render: ({ labels, code, lang, filename, lineNumbers = true, highlight, downloadName }, state, api): VNode => {
    const lines = code.replace(/\n$/, "").split("\n");
    const visible = state.all ? lines : lines.slice(0, LINES_AT);
    const marked = new Set(highlight ?? []);
    const action = (label: string, spoken: string, onClick: () => void) =>
      h("button", { type: "button", class: "sc-code__copy", onClick, "aria-label": spoken }, h("span", null, label));
    return h(
      "div",
      { class: "sc-code" },
      h(
        "div",
        { class: "sc-code__head" },
        h("span", { class: "sc-code__file" }, h("span", { class: "sc-code__lang" }, filename ?? lang ?? "code")),
        action(state.copied ? labels.copied : labels.copy, state.copied ? labels.copied : labels.copyCode, () => {
          void copyText(code).then((ok) => {
            if (!ok) return;
            state.copied = true;
            api.redraw();
            clearTimeout(state.timer);
            state.timer = setTimeout(() => {
              state.copied = false;
              api.redraw();
            }, 1200);
          });
        }),
        downloadName ? action(labels.downloadShort, labels.download(downloadName), () => download(code, downloadName)) : null,
      ),
      h(
        "div",
        { class: lineNumbers ? "sc-code__body" : "sc-code__body sc-code__body--nogutter", tabindex: 0 },
        visible.map((line, i) =>
          h(
            "div",
            { class: marked.has(i + 1) ? "sc-code__row sc-code__row--mark" : "sc-code__row" },
            lineNumbers ? h("span", { class: "sc-code__ln" }, i + 1) : null,
            h("code", { class: "sc-code__line" }, line || " "),
          ),
        ),
      ),
      lines.length > LINES_AT
        ? button(state.all ? labels.showFewerLines : labels.showAllLines(lines.length), () => {
            state.all = !state.all;
            api.redraw();
          }, "sc-btn--ghost sc-btn--sm sc-code__more")
        : null,
    );
  },
  destroy: (state) => clearTimeout(state.timer),
});
