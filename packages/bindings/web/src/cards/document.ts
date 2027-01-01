// A document card: rendered markdown that can be opened larger, and a selection the reader can ask about.

import type { DocumentCard } from "@supersolutions/super-harness-core";
import type { MarkdownBlock } from "@supersolutions/super-harness-core";
import { renderMarkdownWithAnchors } from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "../dom.js";
import { button, root, takeAway, type CardProps } from "../card.js";

type Selected = { blocks: [number, number]; start: number; end: number; text: string };

function anchorOf(node: Node | null): number | null {
  let el = node instanceof HTMLElement ? node : (node?.parentElement ?? null);
  while (el) {
    const raw = el.dataset?.["scBlock"];
    if (raw !== undefined && Number.isInteger(Number(raw))) return Number(raw);
    el = el.parentElement;
  }
  return null;
}

/** The whole source blocks a selection touches, so what is quoted is the markdown the model wrote. */
function resolveSelection(container: HTMLElement, blocks: MarkdownBlock[], source: string): Selected | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !selection.toString().trim()) return null;
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return null;
  const from = anchorOf(range.startContainer);
  const to = anchorOf(range.endContainer);
  if (from === null || to === null) return null;
  const first = blocks[Math.min(from, to)];
  const last = blocks[Math.max(from, to)];
  if (!first || !last) return null;
  return { blocks: [Math.min(from, to), Math.max(from, to)], start: first.start, end: last.end, text: source.slice(first.start, last.end) };
}

type State = { expanded: boolean; pending: Selected | null; source?: string; rendered?: ReturnType<typeof renderMarkdownWithAnchors>; release?: () => void };

export const documentCard = view<CardProps<DocumentCard>, State>({
  state: () => ({ expanded: false, pending: null }),
  render: ({ env, spec }, state, api) => {
    if (state.source !== spec.markdown) {
      state.source = spec.markdown;
      state.rendered = renderMarkdownWithAnchors(spec.markdown);
    }
    const toggle = (open: boolean) => {
      state.expanded = open;
      api.redraw();
    };
    const content = (): VNode[] => [
      h(
        "div",
        { class: "sc-doc__head" },
        h("span", { class: "sc-doc__title" }, spec.title),
        h("span", { class: "sc-doc__rev sc-mono", title: env.labels.documentRevision }, `v${spec.revision}`),
        h("button", { type: "button", class: "sc-doc__expand", onClick: () => toggle(!state.expanded), "aria-expanded": state.expanded }, state.expanded ? env.labels.collapse : env.labels.expand),
      ),
      h("div", { class: "sc-card__body sc-doc__body sc-prose", role: "region", "aria-label": env.labels.documentBody, tabindex: 0, html: state.rendered!.html }),
      h(
        "div",
        { class: "sc-doc__quoting" },
        state.pending
          ? h(
              "div",
              { class: "sc-doc__quotebar" },
              h("span", { class: "sc-doc__quotetext" }, state.pending.text.trim().slice(0, 90)),
              button(env.labels.askAboutThis, () => {
                env.quotes.add({ docId: spec.docId, title: spec.title, revision: spec.revision, ...state.pending! });
                state.pending = null;
                window.getSelection()?.removeAllRanges();
                api.redraw();
              }, "sc-btn--sm sc-btn--primary"),
              h("button", { type: "button", class: "sc-doc__quotedismiss", "aria-label": env.labels.dismissQuote, onClick: () => { state.pending = null; api.redraw(); } }, "✕"),
            )
          : null,
      ),
      takeAway({ env, text: () => spec.markdown, filename: `${spec.title || "document"}.md`, mimeType: "text/markdown" }),
    ];
    return h(
      "div",
      { class: "sc-docframe" },
      state.expanded
        ? [
            root({ class: "sc-doc sc-doc--placeholder", "aria-hidden": true }, h("div", { class: "sc-doc__head" }, h("span", { class: "sc-doc__title" }, spec.title), h("span", { class: "sc-muted" }, "opened"))),
            h("div", { class: "sc-doc__scrim", onClick: () => toggle(false) }),
            h("div", { class: "sc-doc__surface", role: "dialog", "aria-label": spec.title }, root({ class: "sc-doc sc-doc--open" }, content())),
          ]
        : root({ class: "sc-doc" }, content()),
    );
  },
  effect: (el, { spec }, state, api) => {
    if (state.release) return;
    const onSelection = () => {
      const container = el.querySelector<HTMLElement>(".sc-doc__body");
      const found = container && resolveSelection(container, state.rendered!.blocks, spec.markdown);
      if (!found) return;
      state.pending = found;
      api.redraw();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !state.expanded) return;
      state.expanded = false;
      api.redraw();
    };
    document.addEventListener("selectionchange", onSelection);
    document.addEventListener("keydown", onKey);
    state.release = () => {
      document.removeEventListener("selectionchange", onSelection);
      document.removeEventListener("keydown", onKey);
    };
  },
  destroy: (state) => state.release?.(),
});
