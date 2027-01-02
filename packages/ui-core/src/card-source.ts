// Refreshing a bound card (one with a `source`), without a UI framework: where the refreshed data is kept, who runs the
// card's tool, one refresh, and the timer. The data lives beside the card, by card id; it is never written to the
// conversation and the model is not told.

import {
  applyCardSourceOutput,
  authorizeCardSource,
  CARD_SOURCE_LIMITS,
  type Card,
  type CardRegistry,
  type CardSource,
  type CardSourceRunner,
  type CardSpec,
} from "@supersolutions/super-harness-core";

/** Where a bound card's data stands. */
export type CardSourceState = {
  /** The refreshed spec, once a refresh succeeded. Until then the card shows the reply's own. */
  spec?: CardSpec;
  status: "idle" | "loading" | "error" | "refused";
  /** When the data shown was fetched. Absent while the card shows the reply's data. */
  updatedAt?: number;
  /** Why the last refresh failed or was refused. */
  message?: string;
};

/**
 * Whether a source may run, asked before the button is drawn and before every timed refresh. A runner that cannot
 * say (one wired to `invokeTool`) leaves it out: its card gets a Refresh button and no timer.
 */
export type CardSourceCheck = (source: CardSource) => { ok: true } | { ok: false; reason: string };

type Listener = () => void;

/** Refreshed card data, by card id. One per provider; it outlives the card views that remount as a turn commits. */
export class CardSourceStore {
  private states = new Map<string, CardSourceState>();
  private listeners = new Set<Listener>();
  get(cardId: string): CardSourceState | undefined {
    return this.states.get(cardId);
  }
  set(cardId: string, patch: Partial<CardSourceState>): void {
    const prev = this.states.get(cardId) ?? { status: "idle" as const };
    this.states.set(cardId, { ...prev, ...patch });
    for (const l of this.listeners) l();
  }
  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

/** What refreshing needs: who runs a source, whether it may, and where the result is kept. */
export type CardSourceRuntime = { run: CardSourceRunner; check?: CardSourceCheck; store: CardSourceStore };

/** The parts of an `AgentClient` the client's own runner uses. */
export type CardSourceClient = {
  invokeTool(tool: string, input: unknown, options: { origin: "card"; cardId: string; signal?: AbortSignal }): ReturnType<CardSourceRunner>;
  getConfig(): { tools: Parameters<typeof authorizeCardSource>[1]; toolResolution: Parameters<typeof authorizeCardSource>[2] };
};

/**
 * The client's own gate as a runner: `client.invokeTool(tool, input, { origin: "card", cardId })`, which allows only
 * `side: "read"` tools its presets grant (deny last), as they are at each refresh, writes nothing to the conversation
 * and applies `CARD_SOURCE_LIMITS` per card. What `CardSourceProvider` uses when it is given no `run`.
 */
export function clientCardSourceRunner(client: CardSourceClient): { run: CardSourceRunner; check: CardSourceCheck } {
  const run: CardSourceRunner = (source, { cardId, signal }) =>
    client.invokeTool(source.tool, source.input ?? {}, { origin: "card", cardId, ...(signal ? { signal } : {}) });
  const check: CardSourceCheck = (source) => {
    const { tools, toolResolution } = client.getConfig();
    const verdict = authorizeCardSource(source, tools, toolResolution);
    return verdict.ok ? { ok: true } : { ok: false, reason: verdict.reason };
  };
  return { run, check };
}


/** Run one refresh and keep what came of it. A refresh already in flight for the card is left to finish. */
export async function refreshCardSource(runtime: CardSourceRuntime, card: Card, source: CardSource, registry: CardRegistry): Promise<void> {
  const current = runtime.store.get(card.id);
  if (current?.status === "loading") return;
  runtime.store.set(card.id, { status: "loading" });
  let outcome;
  try {
    outcome = await runtime.run(source, { cardId: card.id });
  } catch (e) {
    outcome = { state: "failed" as const, message: e instanceof Error ? e.message : String(e) };
  }
  if (outcome.state === "done") {
    const applied = applyCardSourceOutput(registry, card.spec, outcome.output);
    if (applied.ok) runtime.store.set(card.id, { spec: applied.spec, status: "idle", updatedAt: Date.now(), message: undefined });
    else runtime.store.set(card.id, { status: "error", message: applied.error });
  } else if (outcome.state === "refused" && outcome.failure !== "rate-limited") {
    runtime.store.set(card.id, { status: "refused", message: outcome.message ?? "" });
  } else if (outcome.state === "failed") {
    runtime.store.set(card.id, { status: "error", message: outcome.message ?? "" });
  } else {
    // Cancelled, or asked again too soon: nothing changed, so neither does what the card says.
    runtime.store.set(card.id, { status: current?.status === "error" ? "error" : "idle" });
  }
}

const isVisible = () => typeof document === "undefined" || document.visibilityState !== "hidden";

/**
 * Run `refresh` every `everyMs` while `target` is on screen and the page is visible. Coming back after a pause
 * refreshes at once if the card is due. `last` says when the data shown was fetched. Returns the stop.
 */
export function startTimedRefresh(options: { everyMs: number; refresh: () => Promise<void>; target: Element | null; last: { current: number } }): () => void {
  const { everyMs, refresh, target, last } = options;
  let onScreen = true;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (stopped || !onScreen || !isVisible()) return;
    const due = last.current + everyMs - Date.now();
    timer = setTimeout(() => {
      last.current = Date.now();
      void refresh().finally(schedule);
    }, Math.max(0, due));
  };
  const observer =
    typeof IntersectionObserver !== "undefined" && target
      ? new IntersectionObserver((entries) => {
          onScreen = entries.some((e) => e.isIntersecting);
          schedule();
        })
      : undefined;
  if (observer && target) observer.observe(target);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", schedule);
  schedule();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    observer?.disconnect();
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", schedule);
  };
}
