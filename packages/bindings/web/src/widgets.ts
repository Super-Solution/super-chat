// The agent's widgets on their own, for a rail, a header or a screen of your own: the orb, the thinking block, the
// to-do list, the run's plan, streamed text and a code block. Each is one mount over the classes styles.css draws.

import { enLabels, mergeLabels, type Labels, type LabelsOverride } from "@supersolutions/super-chat-ui-core";
import { h, view, type Child, type VNode } from "./dom.js";
import { mount, type MountHandle } from "./host.js";
import { orb, type OrbOptions } from "./orb.js";
import { thinking } from "./thinking.js";
import { codeBlock, type CodeBlockProps } from "./code-block.js";

type WithLabels = { labels?: LabelsOverride };

/* ── rolling count ── */

type Roll = { shown: string; from?: string; up: boolean; timer?: ReturnType<typeof setTimeout>; frame?: number };

/** One character slot. It rolls only when its own glyph changes. */
const digit = view<{ char: string; key: number }, Roll>({
  state: ({ char }) => ({ shown: char, up: false }),
  render: ({ char }, state) =>
    h(
      "span",
      { class: "sc-roll__digit" },
      state.from === undefined
        ? char
        : h("span", { class: state.up ? "sc-roll__inner sc-roll__inner--up" : "sc-roll__inner" }, h("span", null, state.from), h("span", null, state.shown)),
    ),
  effect: (_el, { char }, state, api) => {
    if (char === state.shown) return;
    state.from = state.shown;
    state.shown = char;
    state.up = false;
    clearTimeout(state.timer);
    api.redraw();
    // Two frames: one to paint the old glyph, one to start the move.
    if (typeof requestAnimationFrame === "function")
      state.frame = requestAnimationFrame(() => {
        state.frame = requestAnimationFrame(() => {
          state.up = true;
          api.redraw();
        });
      });
    state.timer = setTimeout(() => {
      state.from = undefined;
      api.redraw();
    }, 380);
  },
  destroy: (state) => {
    clearTimeout(state.timer);
    if (state.frame !== undefined) cancelAnimationFrame(state.frame);
  },
});

/** The whole value carries the label: a screen reader hears "3/5", not three characters mid-roll. */
export const rollingCount = (value: string): VNode =>
  h("span", { class: "sc-roll", "aria-label": value }, value.split("").map((char, i) => digit({ key: i, char })));

/* ── to-do list ── */

export type TodoStatus = "todo" | "active" | "done" | "blocked";
export type TodoItem = { label: string; status?: TodoStatus };
export type TodoListOptions = WithLabels & { items: readonly TodoItem[]; title?: string; defaultCollapsed?: boolean };

const stroke = { fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round" };
const glyph = (name: string, size: number, ...children: Child[]) => h("svg", { class: name, viewBox: "0 0 24 24", width: size, height: size, "aria-hidden": "true" }, ...children);
const path = (d: string, extra: Record<string, unknown> = stroke) => h("path", { d, ...extra });

const ITEM_ICONS: readonly [TodoStatus, string, () => VNode][] = [
  ["todo", "", () => h("circle", { cx: "12", cy: "12", r: "9", ...stroke, "stroke-width": "1.8", "stroke-dasharray": "1.8 3.6" })],
  ["active", " sc-todo__icon--strong", () => path("m12.75 15 3-3m0 0-3-3m3 3h-7.5M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z")],
  ["done", "", () => path("M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z")],
  ["blocked", " sc-todo__icon--blocked", () => path("M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z")],
];

type TodoProps = TodoListOptions & { words: Labels; key?: string | number };

export const todoList = view<TodoProps, { collapsed?: boolean }>({
  state: () => ({}),
  render: ({ words, items, title = words.todos, defaultCollapsed = false }, state, api) => {
    const collapsed = state.collapsed ?? defaultCollapsed;
    const total = items.length;
    const done = items.filter((item) => item.status === "done").length;
    const running = items.some((item) => item.status === "active");
    const blocked = items.some((item) => item.status === "blocked");
    const head =
      total > 0 && done === total
        ? glyph("sc-todo__headcheck", 16, path("M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12Zm13.36-1.814a.75.75 0 1 0-1.22-.872l-3.236 4.53L9.53 12.22a.75.75 0 0 0-1.06 1.06l2.25 2.25a.75.75 0 0 0 1.14-.094l3.75-5.25Z", { "fill-rule": "evenodd", "clip-rule": "evenodd", fill: "currentColor" }))
        : running || (done > 0 && !blocked)
          ? h("span", { class: "sc-todo__pie", style: { "--sc-todo-pie": `${total ? Math.round((done / total) * 100) : 0}%` }, "aria-hidden": "true" },
              h("svg", { class: "sc-todo__piering", viewBox: "0 0 24 24" }, h("circle", { cx: "12", cy: "12", r: "10.5", ...stroke, "stroke-width": "2.2", "stroke-dasharray": "2.2 4.4" })))
          : glyph("sc-todo__headlist", 16, path("M8.25 6.75h12M8.25 12h12m-12 5.25h12M3.75 6.75h.007v.008H3.75V6.75Zm0 5.25h.007v.008H3.75V12Zm0 5.25h.007v.008H3.75v-.008Z"));
    return h(
      "div",
      { class: "sc-todo" },
      h(
        "button",
        {
          type: "button",
          class: "sc-todo__head",
          "aria-expanded": !collapsed,
          "aria-label": words.toggle(title),
          onClick: () => {
            state.collapsed = !collapsed;
            api.redraw();
          },
        },
        h("span", { class: "sc-todo__headicon" }, head, glyph("sc-todo__chevron", 16, path("m19.5 8.25-7.5 7.5-7.5-7.5", { ...stroke, "stroke-width": "1.8" }))),
        h("span", { class: "sc-todo__title" }, title),
        h("span", { class: "sc-todo__count" }, rollingCount(`${done}/${total}`)),
      ),
      h(
        "div",
        { class: collapsed ? "sc-todo__collapsible sc-todo__collapsible--closed" : "sc-todo__collapsible" },
        h(
          "div",
          { class: "sc-todo__inner" },
          h(
            "ul",
            { class: "sc-todo__list" },
            items.map((item, i) => {
              const status = item.status ?? "todo";
              return h(
                "li",
                { class: `sc-todo__item sc-todo__item--${status}`, style: { "--sc-i": i } },
                h("span", { class: "sc-todo__iconwrap" }, ITEM_ICONS.map(([name, extra, shape]) => glyph(`sc-todo__icon${extra}${status === name ? " sc-todo__icon--on" : ""}`, 16, shape()))),
                // The shimmer overlay reads the words off the attribute, so it can fade over the plain ones.
                h("span", { class: "sc-todo__label", "data-label": item.label }, item.label),
              );
            }),
          ),
        ),
      ),
    );
  },
});

/* ── the run's plan ── */

export type PlanStepStatus = "pending" | "active" | "done" | "failed" | "skipped";
export type PlanStep = { label: string; detail?: string; status?: PlanStepStatus };
export type PlanProgressOptions = WithLabels & {
  steps: readonly PlanStep[];
  title?: string;
  defaultCollapsed?: boolean;
  /** No collapse control, always open: for a rail that has its own header. */
  static?: boolean;
  class?: string;
};

const SETTLED: readonly PlanStepStatus[] = ["done", "skipped", "failed"];
const MARKS: Partial<Record<PlanStepStatus, string>> = { failed: "M8 8l8 8M16 8l-8 8", skipped: "M7.5 12h9" };
const mark = (status: PlanStepStatus): VNode =>
  h(
    "svg",
    { class: "sc-plan__glyph", viewBox: "0 0 24 24", "aria-hidden": "true" },
    path(MARKS[status] ?? "m6.5 12.4 3.8 3.8 7.2-8.4", { ...stroke, "stroke-width": "2.6", class: "sc-plan__draw", pathLength: "1" }),
  );

type PlanProps = PlanProgressOptions & { words: Labels; key?: string | number };

export const planProgress = view<PlanProps, { collapsed?: boolean }>({
  state: () => ({}),
  render: (props, state, api) => {
    const { words, steps, title = words.progress, defaultCollapsed = false } = props;
    const pinned = Boolean(props.static);
    const open = pinned || !(state.collapsed ?? defaultCollapsed);
    const total = steps.length;
    const settled = steps.filter((step) => SETTLED.includes(step.status ?? "pending")).length;
    const active = steps.find((step) => step.status === "active");
    const failed = steps.some((step) => step.status === "failed");
    const allDone = total > 0 && settled === total;
    // Folded, the head still says which state the list is in.
    const summary = failed ? words.blocked : allDone ? words.complete : (active?.label ?? title);
    return h(
      "section",
      { class: props.class ? `sc-plan ${props.class}` : "sc-plan", "data-state": failed ? "failed" : allDone ? "done" : "running", "aria-label": title },
      h(
        "button",
        {
          type: "button",
          class: "sc-plan__head",
          "aria-expanded": open,
          "aria-label": words.planStatus(title, settled, total, summary),
          disabled: pinned,
          onClick: () => {
            if (pinned) return;
            state.collapsed = open;
            api.redraw();
          },
        },
        h("span", { class: "sc-plan__title" }, open ? title : summary),
        h("span", { class: "sc-plan__count", "aria-hidden": "true" }, rollingCount(`${settled}/${total}`)),
        pinned ? null : glyph("sc-plan__chevron", 12, path("m4.5 15.75 7.5-7.5 7.5 7.5", { ...stroke, "stroke-width": "1.8" })),
      ),
      // Outside the folding part: folded, it is all that still carries progress.
      h("span", { class: "sc-plan__meter", "aria-hidden": "true" }, steps.map((step, i) => h("span", { class: "sc-plan__seg", "data-status": step.status ?? "pending", style: { "--sc-i": i } }))),
      h(
        "div",
        { class: open ? "sc-plan__collapsible" : "sc-plan__collapsible sc-plan__collapsible--closed" },
        h(
          "div",
          { class: "sc-plan__inner" },
          h(
            "ol",
            { class: "sc-plan__list" },
            steps.map((step, i) => {
              const status = step.status ?? "pending";
              const last = i === total - 1;
              return h(
                "li",
                { class: "sc-plan__step", "data-status": status, "data-last": last ? "" : undefined, style: { "--sc-i": i } },
                h("span", { class: "sc-plan__rail", "aria-hidden": "true" },
                  h("span", { class: "sc-plan__node" }, mark(status), h("span", { class: "sc-plan__halo" })),
                  last ? null : h("span", { class: "sc-plan__spine" })),
                h("span", { class: "sc-plan__body" },
                  h("span", { class: "sc-plan__label", "data-label": step.label }, step.label),
                  step.detail ? h("span", { class: "sc-plan__detail" }, step.detail) : null),
              );
            }),
          ),
        ),
      ),
    );
  },
});

/* ── streamed text ── */

export type StreamingTextOptions = {
  text: string;
  /** True while more tokens may still arrive. */
  streaming?: boolean;
  class?: string;
  /** How long a still-open stream stays quiet before the caret blinks. */
  quietMs?: number;
};

type Caret = { seen: string; quiet: boolean; timer?: ReturnType<typeof setTimeout> };

export const streamingText = view<StreamingTextOptions, Caret>({
  state: ({ text }) => ({ seen: text, quiet: false }),
  render: (props, state) =>
    h(
      "div",
      { class: props.class ? `sc-prose sc-msg__text ${props.class}` : "sc-prose sc-msg__text" },
      props.text,
      props.streaming ? h("span", { class: state.quiet ? "sc-caret" : "sc-caret sc-caret--steady", "aria-hidden": "true" }) : null,
    ),
  effect: (_el, { text, streaming, quietMs = 420 }, state, api) => {
    if (!streaming) {
      clearTimeout(state.timer);
      state.seen = text;
      state.quiet = false;
      return;
    }
    if (text === state.seen) return;
    state.seen = text;
    clearTimeout(state.timer);
    if (state.quiet) {
      state.quiet = false;
      api.redraw();
    }
    state.timer = setTimeout(() => {
      state.quiet = true;
      api.redraw();
    }, quietMs);
  },
  destroy: (state) => clearTimeout(state.timer),
});

/* ── mounts ── */

function widget<O extends object>(container: HTMLElement, initial: O, draw: (options: O) => Child): MountHandle<O> {
  return mount(container, initial, () => ({ class: "sc-widget", draw }));
}
const words = (options: WithLabels) => mergeLabels(enLabels, options.labels ?? {});

export type ThinkingOptions = WithLabels & { text: string; streaming?: boolean; elapsedMs?: number };

/** A value such as "3/5" whose changed characters roll. */
export const mountRollingCount = (container: HTMLElement, options: { value: string }) => widget(container, options, (o) => rollingCount(o.value));
export const mountOrb = (container: HTMLElement, options: OrbOptions = {}) => widget(container, options, orb);
export const mountThinking = (container: HTMLElement, options: ThinkingOptions) =>
  widget(container, options, (o) => thinking({ env: { labels: words(o) }, text: o.text, streaming: o.streaming, elapsedMs: o.elapsedMs }));
export const mountTodoList = (container: HTMLElement, options: TodoListOptions) => widget(container, options, (o) => todoList({ ...o, words: words(o) }));
export const mountPlanProgress = (container: HTMLElement, options: PlanProgressOptions) => widget(container, options, (o) => planProgress({ ...o, words: words(o) }));
export const mountStreamingText = (container: HTMLElement, options: StreamingTextOptions) => widget(container, options, (o) => streamingText(o));
export const mountCodeBlock = (container: HTMLElement, options: CodeBlockProps & WithLabels) => widget(container, options, (o) => codeBlock({ ...o, labels: words(o) }));
