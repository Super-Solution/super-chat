// Card data binding on a phone (core: cards/source.ts). A bindable card with a `source` says where its data stands and
// takes a Refresh button; a source with a timer refreshes itself while the card is mounted and the app is in front.
// Nothing refreshes until a host puts `CardSourceProvider` above the cards, as on the web. Refreshed data stays beside
// the card: it is not written to the conversation and the model is not told.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { AppState, Pressable, Text, View } from "react-native";
import { CARD_SOURCE_LIMITS, getCardSource, type Card, type CardRegistry, type CardSourceRunner, type CardSpec } from "@supersolutions/super-harness-core";
import { useOptionalAgentClient } from "@supersolutions/super-chat-react";
import { CardSourceStore, clientCardSourceRunner, refreshCardSource, type CardSourceCheck, type CardSourceRuntime, type CardSourceState, type Labels } from "@supersolutions/super-chat-ui-core";
import { useChatLayout, type ChatTheme } from "./theme.js";

const Runtime = createContext<CardSourceRuntime | null>(null);

export type CardSourceProviderProps = {
  /**
   * Runs a card's source. Left out, the `AgentClient` in context runs it, which allows only tools that read. `null`
   * turns refreshing off. A runner of your own must apply the same rule.
   */
  run?: CardSourceRunner | null;
  /** Asked before a Refresh button is drawn and before every timed refresh. */
  check?: CardSourceCheck;
  /** Where refreshed data is kept. Pass one to share it between providers. */
  store?: CardSourceStore;
  children: ReactNode;
};

export function CardSourceProvider({ run, check, store: given, children }: CardSourceProviderProps) {
  const client = useOptionalAgentClient();
  const own = useMemo(() => new CardSourceStore(), []);
  const store = given ?? own;
  const value = useMemo<CardSourceRuntime | null>(() => {
    if (run === null) return null;
    if (run) return { run, store, ...(check ? { check } : {}) };
    if (!client) return null;
    const fromClient = clientCardSourceRunner(client);
    return { run: fromClient.run, check: check ?? fromClient.check, store };
  }, [run, check, client, store]);
  return <Runtime.Provider value={value}>{children}</Runtime.Provider>;
}

const IDLE: CardSourceState = { status: "idle" };
const never = () => () => {};

export type CardSourceBinding = {
  /** The spec to draw: refreshed, or the reply's own. */
  spec: CardSpec;
  state: CardSourceState;
  refusal?: string;
  everyMs?: number;
  refresh: () => void;
};

/** The binding of one card, or `null` for a card with no `source`, a kind that is not bindable, or no provider. */
export function useCardSource(card: Card, registry: CardRegistry, enabled: boolean): CardSourceBinding | null {
  const runtime = useContext(Runtime);
  const source = enabled ? getCardSource(card.spec) : undefined;
  const active = source && registry.get(card.spec.kind)?.bindable ? runtime : null;
  const read = () => active?.store.get(card.id) ?? IDLE;
  const state = useSyncExternalStore(active ? active.store.subscribe : never, read, read);
  const checked = active && source && active.check ? active.check(source) : undefined;
  const refusal = state.status === "refused" ? state.message : checked && !checked.ok ? checked.reason : undefined;
  const timing = source && typeof source.refresh === "object" && source.refresh !== null ? source.refresh : undefined;
  // A timer only for a source the host can vouch for, and never faster than the limit.
  const everyMs = active?.check && refusal === undefined && typeof timing?.everyMs === "number" ? Math.max(CARD_SOURCE_LIMITS.minEveryMs, timing.everyMs) : undefined;

  const latest = useRef({ active, source, card, registry });
  latest.current = { active, source, card, registry };
  const run = useCallback(async () => {
    const now = latest.current;
    if (now.active && now.source) await refreshCardSource(now.active, now.card, now.source, now.registry);
  }, []);

  const last = useRef(state.updatedAt ?? Date.now());
  if (state.updatedAt !== undefined) last.current = state.updatedAt;
  useEffect(() => {
    if (!everyMs) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const schedule = () => {
      clearTimeout(timer);
      if (stopped || AppState.currentState === "background" || AppState.currentState === "inactive") return;
      timer = setTimeout(() => {
        last.current = Date.now();
        void run().finally(schedule);
      }, Math.max(0, last.current + everyMs - Date.now()));
    };
    const watching = AppState.addEventListener("change", schedule);
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
      watching.remove();
    };
  }, [everyMs, run]);

  if (!active) return null;
  return {
    spec: state.spec ?? card.spec,
    state,
    ...(refusal !== undefined ? { refusal } : {}),
    ...(everyMs !== undefined ? { everyMs } : {}),
    refresh: () => void run(),
  };
}

/** The line at the foot of a bound card. */
export function CardSourceBar({ binding, theme, words }: { binding: CardSourceBinding; theme: ChatTheme; words: Labels }) {
  const layout = useChatLayout();
  const { state, everyMs, refusal } = binding;
  const loading = state.status === "loading";
  const stale = everyMs !== undefined && state.updatedAt !== undefined && Date.now() - state.updatedAt > everyMs * 2 + CARD_SOURCE_LIMITS.minEveryMs;
  const failed = state.status === "error";
  const text = refusal !== undefined ? words.cardRefreshNotAllowed
    : loading ? words.cardRefreshing
    : failed ? words.cardRefreshFailed(state.updatedAt)
    : stale ? words.cardMaybeStale
    : state.updatedAt !== undefined ? words.cardUpdated(state.updatedAt)
    : everyMs !== undefined ? words.cardRefreshesEvery(Math.round(everyMs / 1000))
    : words.cardFromReply;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
    <Text accessibilityLiveRegion="polite" style={{ flex: 1, color: failed || stale ? theme.danger : theme.muted, fontSize: 13 }}>{text}</Text>
    {refusal === undefined ? <Pressable accessibilityRole="button" accessibilityState={{ disabled: loading, busy: loading }} disabled={loading} onPress={binding.refresh}
      style={{ minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 12, opacity: loading ? 0.5 : 1 }}>
      <Text style={{ color: theme.accent }}>{words.cardRefresh}</Text>
    </Pressable> : null}
  </View>;
}
