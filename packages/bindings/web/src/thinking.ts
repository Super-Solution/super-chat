// The reasoning block: lines that scroll themselves while the model thinks, then fold into "Thought for Ns".

import { thinkingLines } from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "./dom.js";

import { chevron, classed } from "./icons.js";
import type { Env } from "./env.js";

// Geometry: keep in step with the CSS.
const LINE_H = 40; // 2 lines × 20px
const GAP = 4;
const MAX_H = 180;
const FADE = 16;

type Props = { env: Pick<Env, "labels">; text: string; streaming?: boolean; elapsedMs?: number; key?: string | number };
type State = { open: boolean; top: boolean; bottom: boolean; startedAt?: number; measured?: number };

export const thinking = view<Props, State>({
  state: () => ({ open: false, top: false, bottom: true }),
  render: ({ env, text, streaming = false, elapsedMs }, state, api): VNode => {
    const labels = env.labels;
    // Measured here when the caller does not: the elapsed time is the point of the folded summary.
    if (streaming) state.startedAt ??= Date.now();
    else if (state.startedAt !== undefined) state.measured ??= Date.now() - state.startedAt;

    const lines = thinkingLines(text);
    if (!lines.length) return streaming ? h("span", { class: "sc-shimmer", role: "status" }, labels.thinking.replace(/…$/, "")) : h("span", { hidden: true });

    const done = !streaming;
    const expanded = done ? state.open : true;
    const elapsed = elapsedMs ?? state.measured;
    const seconds = elapsed === undefined ? undefined : Math.max(1, Math.round(elapsed / 1000));
    const contentH = lines.length * LINE_H + (lines.length - 1) * GAP;
    const capped = contentH > MAX_H;
    const scrollable = done && state.open;
    const showTop = scrollable ? state.top : capped;
    const showBottom = scrollable ? state.bottom : capped;
    const mask = capped
      ? `linear-gradient(to bottom, transparent 0, #000 ${showTop ? FADE : 0}px, #000 calc(100% - ${showBottom ? FADE : 0}px), transparent 100%)`
      : "none";
    const title = done ? (seconds !== undefined ? labels.thoughtFor(String(seconds)) : labels.thought) : labels.thinking;
    const verb = labels.thought;

    return h(
      "div",
      { class: "sc-think" },
      h(
        "button",
        {
          type: "button",
          class: `sc-think__head${done ? " sc-think__head--clickable" : ""}`,
          "aria-expanded": expanded,
          // The name starts with the words on screen (WCAG 2.5.3) and then says what the button does.
          "aria-label": `${title}. ${labels.toggleThought}`,
          onClick: () => {
            if (!done) return;
            state.open = !state.open;
            if (state.open) {
              state.top = false;
              state.bottom = true;
            }
            api.redraw();
          },
        },
        done
          ? h("span", { class: "sc-think__label" }, title.startsWith(verb) ? [h("span", { class: "sc-think__verb" }, verb), title.slice(verb.length)] : title)
          : h("span", { class: "sc-think__label sc-shimmer" }, labels.thinking),
        done ? classed(chevron(true), "sc-think__chevron") : null,
      ),
      h(
        "div",
        { class: `sc-think__collapsible${expanded ? "" : " sc-think__collapsible--closed"}` },
        h(
          "div",
          { class: "sc-think__inner" },
          h(
            "div",
            {
              class: `sc-think__viewport${scrollable ? " sc-think__viewport--scroll" : ""}`,
              style: { height: `${capped ? MAX_H : contentH}px`, "-webkit-mask-image": mask, "mask-image": mask },
              onScroll: (event: Event) => {
                if (!scrollable) return;
                const el = event.currentTarget as HTMLElement;
                const top = el.scrollTop > 1;
                const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
                if (top === state.top && bottom === state.bottom) return;
                state.top = top;
                state.bottom = bottom;
                api.redraw();
              },
            },
            h(
              "div",
              // While streaming the stream is pushed up so the newest line sits at the bottom edge.
              { class: "sc-think__stream", style: { transform: `translateY(${!scrollable && capped ? MAX_H - FADE - contentH : 0}px)` } },
              lines.map((line) => h("p", { class: "sc-think__line" }, line)),
            ),
          ),
        ),
      ),
    );
  },
});
