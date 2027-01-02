// Markdown on screen: settled blocks stay put while a reply streams, code and table buttons work, and card links
// (`[label](#card:...)`) point at the card they name.

import { parseCardRef, type CardRef, type CardRefHost, type CardRefResult } from "@supersolutions/super-harness-core";
import { decorateActions, newProseState, runAction, showBlocks, type ProseState } from "@supersolutions/super-chat-ui-core";
import { h, view } from "./dom.js";
import type { Env } from "./env.js";

const SELECTOR = ".sc-ref[data-ref-live]";

type State = { shown: ProseState; hover?: HTMLElement; focus?: HTMLElement; lit?: HTMLElement; dismissed?: HTMLElement; decorated?: unknown; env?: Env };

function readRef(el: HTMLElement): CardRef | undefined {
  const parsed = parseCardRef(el.getAttribute("data-ref"));
  return parsed.ok ? parsed.ref : undefined;
}

/** A link nothing on screen answers becomes plain text with the reason on hover. */
function degrade(el: HTMLElement, reason: string): void {
  el.setAttribute("data-ref-state", "unavailable");
  el.setAttribute("data-ui-dead", el.getAttribute("data-ref") ?? "");
  el.setAttribute("title", reason);
  for (const name of ["tabindex", "role", "data-ref-live"]) el.removeAttribute(name);
}

function sync(state: State, host: CardRefHost, say: boolean): void {
  const next = state.hover ?? state.focus;
  if (next === state.lit) return;
  if (state.lit) {
    const previous = readRef(state.lit);
    state.lit = undefined;
    if (previous) host.ref(previous, "leave");
  }
  const ref = next && readRef(next);
  if (!next || !ref) return;
  state.lit = next;
  settle(state, next, host.ref(ref, "enter"), say);
}

function settle(state: State, el: HTMLElement, result: CardRefResult, say: boolean): void {
  if (result.ok) {
    if (say && result.label) state.env?.announce(result.label);
    return;
  }
  degrade(el, result.reason);
  if (state.lit === el) state.lit = undefined;
  if (state.hover === el) state.hover = undefined;
  if (state.focus === el) state.focus = undefined;
  if (state.env) sync(state, state.env.refHost, false);
}

const refOfTarget = (event: Event): HTMLElement | undefined => {
  const el = event.target instanceof Element ? event.target.closest<HTMLElement>(SELECTOR) : null;
  return el && (event.currentTarget as HTMLElement).contains(el) ? el : undefined;
};

function activate(state: State, el: HTMLElement): void {
  const ref = readRef(el);
  if (ref && state.env) settle(state, el, state.env.refHost.ref(ref, "activate"), true);
}

export const prose = view<{ env: Env; html: string | readonly string[]; class: string }, State>({
  state: () => ({ shown: newProseState() }),
  render: (props, state) => {
    state.env = props.env;
    const host = () => state.env!.refHost;
    return h("div", {
      class: props.class,
      external: true,
      onMouseOver: (event: Event) => {
        const el = refOfTarget(event);
        if (!el || state.dismissed === el) return;
        state.hover = el;
        sync(state, host(), false);
      },
      onMouseOut: (event: MouseEvent) => {
        const el = refOfTarget(event);
        if (!el || el !== state.hover) return;
        if (event.relatedTarget instanceof Node && el.contains(event.relatedTarget)) return;
        state.hover = undefined;
        if (state.dismissed === el) state.dismissed = undefined;
        sync(state, host(), false);
      },
      onFocusIn: (event: Event) => {
        const el = refOfTarget(event);
        if (!el) return;
        state.focus = el;
        sync(state, host(), true);
      },
      onFocusOut: (event: Event) => {
        const el = refOfTarget(event);
        if (!el || el !== state.focus) return;
        state.focus = undefined;
        sync(state, host(), false);
      },
      onClick: (event: Event) => {
        if (runAction(event.target, props.env.labels)) return event.preventDefault();
        const el = refOfTarget(event);
        if (!el) return;
        event.preventDefault();
        activate(state, el);
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === "Escape" && state.lit) {
          state.dismissed = state.hover;
          state.hover = state.focus = undefined;
          return sync(state, host(), false);
        }
        if (event.key !== "Enter" && event.key !== " ") return;
        const el = refOfTarget(event);
        if (!el) return;
        event.preventDefault();
        activate(state, el);
      },
    });
  },
  effect: (root, props, state) => {
    const parts = typeof props.html === "string" ? [props.html] : props.html;
    const edited = showBlocks(root, state.shown, parts, "data-sc-new");
    if (!edited && state.decorated === props.env.labels) return;
    state.decorated = props.env.labels;
    decorateActions(root, props.env.labels);
    for (const el of root.querySelectorAll<HTMLElement>(".sc-ref")) {
      const ref = el.getAttribute("data-ref") ?? "";
      if (el.getAttribute("data-ref-live") === ref || el.getAttribute("data-ui-dead") === ref) continue;
      el.removeAttribute("data-ref-state");
      el.removeAttribute("title");
      const parsed = parseCardRef(ref);
      if (!parsed.ok) {
        degrade(el, parsed.error);
        continue;
      }
      el.setAttribute("data-ref-live", ref);
      el.setAttribute("tabindex", "0");
      el.setAttribute("role", "button");
    }
    if (state.lit && !root.contains(state.lit)) {
      props.env.refHost.ref(null, "leave");
      state.hover = state.focus = state.lit = undefined;
    }
  },
  destroy: (state) => {
    if (state.lit) state.env?.refHost.ref(null, "leave");
  },
});

