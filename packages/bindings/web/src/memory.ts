// The memory screen: the facts an agent keeps across conversations (a `MemoryStore`), newest first, each editable and
// deletable, with "clear all", an undo for both kinds of delete, and a memory extractor's suggestions to approve.
// The rules are ui-core's `createMemoryManager`.

import type { MemoryEntry, MemoryStore, MemorySuggestionQueue } from "@supersolutions/super-harness-core";
import { createMemoryManager, enLabels, mergeLabels, memoryTime, type Labels, type LabelsOverride, type MemoryManager, type MemoryManagerSnapshot } from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "./dom.js";
import { mount, type MountHandle } from "./host.js";
import { pencilIcon } from "./icons.js";

export type MountMemoryPanelOptions = {
  /** The store to show, or a manager (`createMemoryManager`) shared with other readers. */
  store: MemoryStore | MemoryManager;
  vars?: Record<string, unknown>;
  /** A fact to bring into view and mark, for example the one a note in the conversation was about (`onOpenMemory`). */
  focusKey?: string;
  /** Draws a close button when given. */
  onClose?: () => void;
  /** A memory extractor's approval queue. */
  suggestions?: MemorySuggestionQueue;
  labels?: LabelsOverride;
};

/** False in a test DOM without `matchMedia`, and when the person asked for less motion. */
const motionOk = () => typeof window.matchMedia === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** How long a leaving row or undo bar stays: its fold is `--sc-dur-1`, with a frame to spare. */
const LEAVE_MS = 160;
/** The tint over a fact, `sc-memory-mark` in styles.css. */
const TINT_MS = 1600;
/** A row moving to its new place. */
const MOVE = { duration: 320, easing: "cubic-bezier(0.4, 0, 0.2, 1)" };

const trashIcon = (): VNode =>
  h(
    "svg",
    { viewBox: "0 0 16 16", width: 14, height: 14, "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": "1.4", "stroke-linecap": "round", "stroke-linejoin": "round" },
    h("path", { d: "M2.75 4.25h10.5M6.25 4.25V2.75h3.5v1.5M4.25 4.25l.6 8.6a1 1 0 0 0 1 .9h4.3a1 1 0 0 0 1-.9l.6-8.6" }),
  );

type State = {
  editing?: string;
  draft: string;
  tint?: { key: string; n: number };
  tintFor?: string;
  tintTimer?: ReturnType<typeof setTimeout>;
  /** The entries of the last draw, to see what left and what arrived. */
  shown: readonly MemoryEntry[];
  seen?: Set<string>;
  entering: Map<string, number>;
  leaving: { entry: MemoryEntry; index: number }[];
  leaveTimer?: ReturnType<typeof setTimeout>;
  bar: MemoryManagerSnapshot["removed"];
  barTimer?: ReturnType<typeof setTimeout>;
  order: string;
  before?: Map<string, number>;
  focus?: { key: string; what: "box" | "button" | "row" };
};

type Props = { manager: MemoryManager; snapshot: MemoryManagerSnapshot; labels: Labels; focusKey?: string; onClose?: () => void; key?: string };

const panel = view<Props, State>({
  state: ({ focusKey }) => ({
    draft: "",
    shown: [],
    entering: new Map(),
    leaving: [],
    bar: null,
    order: "",
    tintFor: focusKey,
    tint: focusKey ? { key: focusKey, n: 0 } : undefined,
    focus: focusKey ? { key: focusKey, what: "row" } : undefined,
  }),
  render: ({ manager, snapshot, labels, focusKey, onClose }, state, api) => {
    const { entries, status, failure, removed, suggestions } = snapshot;
    const redraw = api.redraw;

    if (state.tintFor !== focusKey) {
      state.tintFor = focusKey;
      state.tint = focusKey ? { key: focusKey, n: (state.tint?.n ?? 0) + 1 } : undefined;
      if (focusKey) state.focus = { key: focusKey, what: "row" };
    }
    // The tint ends on its own, so a row that leaves and comes back is not tinted again.
    if (state.tint && !state.tintTimer) {
      state.tintTimer = setTimeout(() => {
        state.tintTimer = undefined;
        state.tint = undefined;
        redraw();
      }, TINT_MS);
    }

    // Rows that left stay a moment, folding away where they were; rows that arrive after the first list unfold in place.
    if (status === "ready" && !state.seen) state.seen = new Set(entries.map((e) => e.key));
    if (state.shown !== entries) {
      const now = new Set(entries.map((e) => e.key));
      const left = state.shown.flatMap((entry, index) => (now.has(entry.key) ? [] : [{ entry, index }]));
      const kept = state.leaving.filter((l) => !now.has(l.entry.key) && !left.some((x) => x.entry.key === l.entry.key));
      for (const l of left) state.seen?.delete(l.entry.key);
      let batch = 0;
      if (state.seen) {
        for (const e of entries) {
          if (state.seen.has(e.key)) continue;
          state.seen.add(e.key);
          state.entering.set(e.key, Math.min(batch++, 8));
        }
      }
      state.shown = entries;
      state.leaving = motionOk() ? [...kept, ...left] : [];
      if (state.leaving.length) {
        clearTimeout(state.leaveTimer);
        state.leaveTimer = setTimeout(() => {
          state.leaving = [];
          redraw();
        }, LEAVE_MS);
      }
    }
    const rows: { entry: MemoryEntry; leaving?: boolean }[] = entries.map((entry) => ({ entry }));
    for (const l of [...state.leaving].sort((a, b) => a.index - b.index)) rows.splice(Math.min(l.index, rows.length), 0, { entry: l.entry, leaving: true });

    // The undo bar folds away too, rather than letting the list jump up under it.
    if (removed) {
      state.bar = removed;
      clearTimeout(state.barTimer);
      state.barTimer = undefined;
    } else if (state.bar && !state.barTimer) {
      state.barTimer = setTimeout(
        () => {
          state.barTimer = undefined;
          state.bar = null;
          redraw();
        },
        motionOk() ? LEAVE_MS : 0,
      );
    }
    const undoing = removed ?? state.bar;

    // A row whose place changed moves there: where each was is read while the page still shows the old order.
    const order = rows.map((r) => r.entry.key).join("\n");
    const list = api.el()?.querySelector<HTMLElement>(":scope > ul.sc-memory__list");
    if (order !== state.order && state.order && list && motionOk()) {
      state.before = new Map([...list.children].map((li) => [(li as HTMLElement).dataset["key"] ?? "", (li as HTMLElement).offsetTop]));
    }
    state.order = order;

    const row = ({ entry, leaving }: { entry: MemoryEntry; leaving?: boolean }) => {
      const id = `${api.id}-${entry.key.replace(/[^\w-]/g, "_")}`;
      const editing = state.editing === entry.key;
      const unfold = state.entering.get(entry.key);
      const focused = entry.key === focusKey;
      const close = () => {
        state.editing = undefined;
        state.focus = { key: entry.key, what: "button" };
        redraw();
      };
      const save = () => {
        const words = state.draft.trim();
        if (!words) return;
        close();
        if (words === entry.value) return;
        state.tint = { key: entry.key, n: (state.tint?.n ?? 0) + 1 };
        clearTimeout(state.tintTimer);
        state.tintTimer = undefined;
        void manager.update(entry.key, words);
      };
      const action = (label: string, icon: VNode, onClick: () => void) =>
        h("button", { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm sc-memory__icon", "aria-label": label, "aria-describedby": id, title: label, onClick }, icon);
      return h(
        "li",
        {
          key: entry.key,
          class: `sc-memory__item${focused ? " sc-memory__item--focus" : ""}${editing ? " sc-memory__item--editing" : ""}${unfold !== undefined ? " sc-memory__item--enter" : ""}${leaving ? " sc-memory__item--leaving" : ""}`,
          "data-key": entry.key,
          "aria-hidden": leaving || undefined,
          style: unfold ? { "--sc-i": unfold } : undefined,
        },
        state.tint?.key === entry.key ? h("span", { key: `mark:${state.tint.n}`, class: "sc-memory__mark", "aria-hidden": true }) : null,
        h(
          "div",
          { key: "clip", class: "sc-memory__clip" },
          h(
            "div",
            { class: "sc-memory__row" },
            editing
              ? h(
                  "div",
                  { key: "edit", class: "sc-memory__edit" },
                  h("textarea", {
                    class: "sc-memory__input",
                    rows: 3,
                    value: state.draft,
                    "aria-label": labels.memoryEdit,
                    onInput: (event: Event) => {
                      state.draft = (event.target as HTMLTextAreaElement).value;
                      redraw();
                    },
                    onKeyDown: (event: KeyboardEvent) => {
                      if (event.isComposing || event.keyCode === 229) return;
                      if (event.key === "Escape") {
                        event.preventDefault();
                        close();
                      } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                        event.preventDefault();
                        save();
                      }
                    },
                  }),
                  h(
                    "div",
                    { class: "sc-memory__editbar" },
                    h("button", { type: "button", class: "sc-btn sc-btn--primary sc-btn--sm", disabled: !state.draft.trim(), onClick: save }, labels.memorySave),
                    h("button", { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm", onClick: close }, labels.cancel),
                  ),
                )
              : [
                  h(
                    "div",
                    { key: "text", class: "sc-memory__text" },
                    h("p", { class: "sc-memory__value", id }, entry.value),
                    h(
                      "div",
                      { class: "sc-memory__meta sc-muted" },
                      h("time", { class: "sc-memory__time", datetime: new Date(entry.updatedAt).toISOString() }, memoryTime(entry.updatedAt, labels)),
                      entry.source && entry.source !== "model" ? h("span", { class: `sc-memory__source sc-memory__source--${entry.source}` }, labels.memorySource(entry.source)) : null,
                    ),
                  ),
                  // Facts shared by every scope are read-only here.
                  entry.source === "shared"
                    ? null
                    : h(
                        "div",
                        { key: "actions", class: "sc-memory__actions" },
                        action(labels.memoryEdit, pencilIcon(), () => {
                          state.editing = entry.key;
                          state.draft = entry.value;
                          state.focus = { key: entry.key, what: "box" };
                          redraw();
                        }),
                        action(labels.memoryDelete, trashIcon(), () => {
                          if (editing) state.editing = undefined;
                          void manager.remove(entry.key);
                        }),
                      ),
                ],
          ),
        ),
      );
    };

    const button = (label: string, cls: string, onClick: () => void, props: Record<string, unknown> = {}) => h("button", { type: "button", class: cls, onClick, ...props }, label);

    return h(
      "section",
      { class: "sc-memory", "aria-label": labels.memory },
      h(
        "header",
        { key: "head", class: "sc-memory__header" },
        h("h2", { class: "sc-memory__title" }, labels.memory),
        entries.some((e) => e.source !== "shared")
          ? button(labels.memoryClearAll, "sc-btn sc-btn--ghost sc-btn--sm sc-memory__clear", () => {
              state.editing = undefined;
              void manager.clear();
            })
          : null,
        onClose
          ? h(
              "button",
              { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm sc-memory__close", "aria-label": labels.memoryClose, onClick: onClose },
              h("svg", { viewBox: "0 0 16 16", width: 16, height: 16, fill: "none", stroke: "currentColor", "stroke-width": "1.5", "aria-hidden": true }, h("path", { d: "M4 4l8 8M12 4l-8 8" })),
            )
          : null,
      ),
      undoing
        ? h(
            "div",
            { key: "undo", class: `sc-memory__fold${removed ? "" : " sc-memory__fold--leaving"}` },
            h(
              "div",
              { class: "sc-memory__clip" },
              h(
                "div",
                { class: "sc-memory__undo", role: "status" },
                h("span", null, undoing.kind === "all" ? labels.memoryCleared(undoing.entries.length) : labels.memoryDeleted),
                button(labels.memoryUndo, "sc-btn sc-btn--sm", () => void manager.undo(), { disabled: !removed }),
              ),
            ),
          )
        : null,
      failure
        ? h(
            "p",
            { key: "failure", class: "sc-memory__failure", role: "alert" },
            labels.memoryFailed(failure === "accept" ? "save" : failure),
            failure === "load" ? button(labels.retry, "sc-btn sc-btn--ghost sc-btn--sm", () => void manager.refresh()) : null,
          )
        : null,
      suggestions.length
        ? h(
            "section",
            { key: "suggested", class: "sc-memory__suggested", "aria-label": labels.memorySuggested },
            h("h3", { class: "sc-memory__subtitle" }, labels.memorySuggested),
            h(
              "ul",
              { class: "sc-memory__list" },
              suggestions.map((s) =>
                h(
                  "li",
                  { key: s.id, class: "sc-memory__item sc-memory__suggestion" },
                  h(
                    "div",
                    { class: "sc-memory__clip" },
                    h(
                      "div",
                      { class: "sc-memory__row" },
                      h(
                        "div",
                        { class: "sc-memory__text" },
                        h("p", { class: "sc-memory__value" }, s.value),
                        s.replaces ? h("p", { class: "sc-memory__meta sc-muted" }, labels.memoryReplaces(s.replaces.value)) : null,
                      ),
                      h(
                        "div",
                        { class: "sc-memory__actions" },
                        button(labels.memoryAccept, "sc-btn sc-btn--sm", () => void manager.acceptSuggestion(s.id)),
                        button(labels.memoryDismiss, "sc-btn sc-btn--ghost sc-btn--sm", () => manager.dismissSuggestion(s.id)),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          )
        : null,
      status === "ready" && !rows.length ? h("p", { key: "empty", class: "sc-memory__empty sc-muted" }, labels.memoryEmpty) : null,
      rows.length ? h("ul", { key: "list", class: "sc-memory__list" }, rows.map(row)) : null,
    );
  },
  effect: (el, _props, state) => {
    const list = el.querySelector<HTMLElement>(":scope > ul.sc-memory__list");
    const was = state.before;
    state.before = undefined;
    if (was && list) {
      for (const li of [...list.children] as HTMLElement[]) {
        const from = was.get(li.dataset["key"] ?? "");
        const dy = from === undefined ? 0 : from - li.offsetTop;
        if (Math.abs(dy) < 1 || !li.animate) continue;
        // The row travelling up (the one just saved) passes over the rows making room for it.
        if (dy > 0) li.style.zIndex = "1";
        const done = () => (li.style.zIndex = "");
        li.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], MOVE).finished.then(done, done);
      }
    }
    const focus = state.focus;
    if (!focus) return;
    const row = [...((list?.children ?? []) as Iterable<HTMLElement>)].find((li) => li.dataset["key"] === focus.key);
    // The row may not have come back from the store yet.
    if (!row) return;
    state.focus = undefined;
    if (focus.what === "row") row.scrollIntoView?.({ block: "nearest" });
    else if (focus.what === "button") row.querySelector<HTMLElement>(".sc-memory__icon")?.focus();
    else {
      const box = row.querySelector("textarea");
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
    }
  },
  destroy: (state) => {
    clearTimeout(state.tintTimer);
    clearTimeout(state.leaveTimer);
    clearTimeout(state.barTimer);
  },
});

const isManager = (source: MemoryStore | MemoryManager): source is MemoryManager =>
  typeof (source as MemoryManager).get === "function" && typeof (source as MemoryManager).undo === "function";

export function mountMemoryPanel(container: HTMLElement, options: MountMemoryPanelOptions): MountHandle<MountMemoryPanelOptions> {
  return mount(container, options, (redraw) => {
    let manager: MemoryManager;
    const make = (o: MountMemoryPanelOptions) => (isManager(o.store) ? o.store : createMemoryManager(o.store, { vars: o.vars, suggestions: o.suggestions }));
    let key = 0;
    return {
      class: "sc-memoryhost",
      follow: (current) => {
        manager = make(current);
        key++;
        return manager.subscribe(redraw);
      },
      // `vars` by content: a host writing `{ userId }` inline must not start over on every update.
      changed: (before, after) => before.store !== after.store || before.suggestions !== after.suggestions || JSON.stringify(before.vars ?? null) !== JSON.stringify(after.vars ?? null),
      options: (next) => {
        // Opened again, or from a note: show what the store holds now, for a store that cannot say it changed.
        if (manager && next.focusKey) void manager.refresh();
      },
      draw: (current) =>
        panel({
          key: `memory:${key}`,
          manager,
          snapshot: manager.get(),
          labels: mergeLabels(enLabels, current.labels ?? {}),
          focusKey: current.focusKey,
          onClose: current.onClose,
        }),
    };
  });
}
