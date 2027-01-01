"use client";

// Card data binding, the UI half (core: cards/source.ts).
//
// A bindable card with a `source` gets a line at its foot: where its data stands (as of the reply, updated at 14:03,
// refreshing, failed) and a Refresh button. A card whose source refreshes on a timer refreshes itself while it is on
// screen and the page is visible. The refreshed data lives here, beside the card, keyed by the card's id: it is not
// written to the conversation and the model is not told.
//
// Nothing refreshes until a host says how: `CardSourceProvider` (card-source-provider.tsx), with no `run`, builds a
// runner from the `AgentClient` in context (read tools the presets grant, deny last, rate-limited); with `run`, the
// host's own (`invokeTool`, a server route). Without a provider a bound card is drawn as the reply left it.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  CARD_SOURCE_LIMITS,
  getCardSource,
  type Card,
  type CardRegistry,
  type CardSource,
  type CardSpec,
} from "@supersolutions/super-harness-core";
import {
  refreshCardSource,
  startTimedRefresh,
  type CardSourceRuntime,
  type CardSourceState,
} from "@supersolutions/super-chat-ui-core";

export { CardSourceStore, type CardSourceCheck, type CardSourceRuntime, type CardSourceState } from "@supersolutions/super-chat-ui-core";
import { useLabels } from "./labels.js";

/** What a `CardSourceProvider` hands the cards below it. */

// `null` (no provider, or one that turned refreshing off): a bound card shows the reply's data and nothing else.
// The provider lives in its own module (card-source-provider.tsx), so a Thread that never refreshes a card does not
// carry the code that runs tools.
export const CardSourceContext = /* @__PURE__ */ createContext<CardSourceRuntime | null>(null);

const IDLE: CardSourceState = { status: "idle" };
const noop = () => () => {};

export type CardSourceBinding = {
  source: CardSource;
  /** The spec to draw: refreshed, or the reply's own. */
  spec: CardSpec;
  state: CardSourceState;
  /** False when the host turned refreshing off or the source may not run here. */
  canRefresh: boolean;
  /** Why it cannot refresh, when a check said so. */
  refusal?: string;
  /** Milliseconds between timed refreshes, when the source asks for them and may have them. */
  everyMs?: number;
  refresh: () => Promise<void>;
};

/**
 * The binding of one card, or `null` for a card with no `source`, a kind that is not bindable, or no way to refresh.
 * `CardRenderer` uses it; a custom view not drawn with `Card.Root` can call it to draw its own refresh control.
 */
export function useCardSourceBinding(card: Card, registry: CardRegistry, enabled = true): CardSourceBinding | null {
  const runtime = useContext(CardSourceContext);
  const source = enabled ? getCardSource(card.spec) : undefined;
  const bindable = Boolean(source && registry.get(card.spec.kind)?.bindable);
  const active = bindable && runtime ? runtime : null;
  const subscribe = active ? active.store.subscribe : noop;
  // The same read on the server: a store only holds what a refresh in this page put there, so a fresh one is empty.
  const read = () => active?.store.get(card.id) ?? IDLE;
  const state = useSyncExternalStore(subscribe, read, read);
  const checked = active && source && active.check ? active.check(source) : undefined;
  const refusal = state.status === "refused" ? state.message : checked && !checked.ok ? checked.reason : undefined;
  const canRefresh = Boolean(active && source) && refusal === undefined;

  const refresh = useCallback(async () => {
    if (active && source) await refreshCardSource(active, card, source, registry);
  }, [active, source, card, registry]);

  if (!source || !bindable || !active) return null;
  const refreshSpec = source.refresh;
  const timed = typeof refreshSpec === "object" && refreshSpec !== null && typeof refreshSpec.everyMs === "number";
  // A timer only for a source the host can vouch for: one its `check` passes. Never faster than the limit.
  const everyMs = timed && active.check && canRefresh ? Math.max(CARD_SOURCE_LIMITS.minEveryMs, refreshSpec.everyMs) : undefined;
  return {
    source,
    spec: state.spec ?? card.spec,
    state,
    canRefresh,
    ...(refusal !== undefined ? { refusal } : {}),
    ...(everyMs !== undefined ? { everyMs } : {}),
    refresh,
  };
}

/**
 * Runs a timed source while its card is on screen and the page is visible. Coming back after a pause refreshes at
 * once if the card is due.
 */
export function useTimedRefresh(binding: CardSourceBinding | null, target: { current: Element | null }): void {
  const everyMs = binding?.everyMs;
  const refresh = binding?.refresh;
  const updatedAt = binding?.state.updatedAt;
  const lastRef = useRef<number>(updatedAt ?? Date.now());
  if (updatedAt !== undefined) lastRef.current = updatedAt;
  useEffect(() => {
    if (!everyMs || !refresh) return;
    return startTimedRefresh({ everyMs, refresh, target: target.current, last: lastRef });
  }, [everyMs, refresh, target]);
}

/** The line at the foot of a bound card. `Card.Root` draws it; exported for a view that draws its own frame. */
export function CardSourceBar({ binding }: { binding: CardSourceBinding }) {
  const labels = useLabels();
  const { state, everyMs } = binding;
  const loading = state.status === "loading";
  // Hydration: the server never saw a refresh, so a time only appears once one happened in this page.
  const stale = everyMs !== undefined && state.updatedAt !== undefined && Date.now() - state.updatedAt > everyMs * 2 + CARD_SOURCE_LIMITS.minEveryMs;
  let text: string;
  let tone: "" | " sc-tone--warning" = "";
  if (binding.refusal !== undefined) text = labels.cardRefreshNotAllowed;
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
  const why = binding.refusal ?? (state.status === "error" ? state.message : undefined);
  return (
    <div className="sc-card__source" data-status={state.status}>
      <span className={`sc-muted sc-card__source-text${tone}`} role="status" aria-live="polite" title={why || undefined}>
        {loading ? <span className="sc-spinner" aria-hidden /> : null}
        {text}
      </span>
      {binding.canRefresh ? (
        <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm sc-card__refresh" onClick={() => void binding.refresh()} disabled={loading} aria-busy={loading || undefined}>
          <RefreshIcon />
          {labels.cardRefresh}
        </button>
      ) : null}
    </div>
  );
}

function RefreshIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9" />
      <path d="M13.5 2.5v3h-3" />
    </svg>
  );
}
