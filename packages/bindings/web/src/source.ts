// A card bound to a tool (`source`): the line at its foot saying how old its data is, the Refresh button, and the
// timer of a card that refreshes itself. The rules are ui-core's, shared with the React binding.

import { CARD_SOURCE_LIMITS, getCardSource, type Card, type CardSource } from "@supersolutions/super-harness-core";
import { refreshCardSource, startTimedRefresh, type CardSourceState } from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "./dom.js";
import type { Env } from "./env.js";

type Props = { env: Env; card: Card; draw: (card: Card) => VNode; key?: string | number };
type State = { unsubscribe?: () => void; stop?: () => void; timed?: string; last: { current: number }; seen?: CardSourceState };

/** Whether this card has a source this chat can run. */
export function bindable(env: Env, card: Card): CardSource | undefined {
  const source = env.sources ? getCardSource(card.spec) : undefined;
  return source && env.registry.get(card.spec.kind)?.bindable ? source : undefined;
}

const refreshIcon = (): VNode =>
  h(
    "svg",
    { width: 12, height: 12, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": true },
    h("path", { d: "M13.5 8a5.5 5.5 0 1 1-1.6-3.9" }),
    h("path", { d: "M13.5 2.5v3h-3" }),
  );

function bindingOf(env: Env, card: Card, source: CardSource) {
  const runtime = env.sources!;
  const state: CardSourceState = runtime.store.get(card.id) ?? { status: "idle" };
  const checked = runtime.check?.(source);
  const refusal = state.status === "refused" ? state.message : checked && !checked.ok ? checked.reason : undefined;
  const every = typeof source.refresh === "object" && source.refresh !== null ? source.refresh.everyMs : undefined;
  // A timer only for a source the host can vouch for, and never faster than the limit.
  const everyMs = typeof every === "number" && runtime.check && refusal === undefined ? Math.max(CARD_SOURCE_LIMITS.minEveryMs, every) : undefined;
  const refresh = () => refreshCardSource(runtime, card, source, env.registry);
  return { state, refusal, everyMs, refresh };
}

function bar(env: Env, { state, refusal, everyMs, refresh }: ReturnType<typeof bindingOf>): VNode {
  const labels = env.labels;
  const loading = state.status === "loading";
  const stale = everyMs !== undefined && state.updatedAt !== undefined && Date.now() - state.updatedAt > everyMs * 2 + CARD_SOURCE_LIMITS.minEveryMs;
  let text: string;
  let tone = "";
  if (refusal !== undefined) text = labels.cardRefreshNotAllowed;
  else if (loading) text = labels.cardRefreshing;
  else if (state.status === "error") {
    text = labels.cardRefreshFailed(state.updatedAt);
    tone = " sc-tone--warning";
  } else if (stale) {
    text = labels.cardMaybeStale;
    tone = " sc-tone--warning";
  } else if (state.updatedAt !== undefined) text = labels.cardUpdated(state.updatedAt);
  else if (everyMs !== undefined) text = labels.cardRefreshesEvery(Math.round(everyMs / 1000));
  else text = labels.cardFromReply;
  const why = refusal ?? (state.status === "error" ? state.message : undefined);
  return h(
    "div",
    { key: "source", class: "sc-card__source", "data-status": state.status },
    h(
      "span",
      { class: `sc-muted sc-card__source-text${tone}`, role: "status", "aria-live": "polite", title: why || undefined },
      loading ? h("span", { class: "sc-spinner", "aria-hidden": true }) : null,
      text,
    ),
    refusal === undefined
      ? h(
          "button",
          { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm sc-card__refresh", onClick: () => void refresh(), disabled: loading, "aria-busy": loading || undefined },
          refreshIcon(),
          labels.cardRefresh,
        )
      : null,
  );
}

export const boundCard = view<Props, State>({
  state: () => ({ last: { current: Date.now() } }),
  render: ({ env, card, draw }, state, api) => {
    const source = bindable(env, card)!;
    state.unsubscribe ??= env.sources!.store.subscribe(() => {
      if (env.sources!.store.get(card.id) !== state.seen) api.redraw();
    });
    const binding = bindingOf(env, card, source);
    state.seen = env.sources!.store.get(card.id);
    if (binding.state.updatedAt !== undefined) state.last.current = binding.state.updatedAt;
    const shown = binding.state.spec ? { ...card, spec: binding.state.spec } : card;
    const drawn = draw(shown);
    return h("div", { class: "sc-bound" }, { ...drawn, props: { ...drawn.props, append: bar(env, binding) } });
  },
  effect: (el, { env, card }, state) => {
    const source = bindable(env, card)!;
    const { everyMs, state: binding, refresh } = bindingOf(env, card, source);
    el.firstElementChild?.toggleAttribute("data-refreshing", binding.status === "loading");
    const timed = everyMs ? `${card.id}:${everyMs}` : undefined;
    if (timed === state.timed) return;
    state.stop?.();
    state.stop = everyMs ? startTimedRefresh({ everyMs, refresh, target: el, last: state.last }) : undefined;
    state.timed = timed;
  },
  destroy: (state) => {
    state.unsubscribe?.();
    state.stop?.();
  },
});
