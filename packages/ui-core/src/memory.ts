// The memory screen without a framework: what a UI needs to list, edit and forget the facts a
// `MemoryStore` holds, and to say in the conversation that the model remembered or forgot one.
//
// `createMemoryManager` is a small external store (`get` + `subscribe`, the shape React's
// `useSyncExternalStore` and every other binding can read). It re-lists when the store says it
// changed (`MemoryStore.subscribe`, optional) and after its own edits, so a host store without
// notifications still shows what the person did here; what the model writes meanwhile appears the
// next time the screen is opened or `refresh()` is called.
//
// A delete and a clear are undoable: what they took away is held in the snapshot until the next
// change, and `undo()` puts it back with `MemoryStore.restore` (timestamps kept) or, for a store
// without one, with `set`, oldest first.

import type { Labels } from "./labels.js";
import type { ContentPart, MemoryEntry, MemoryStore, MemorySuggestion, MemorySuggestionQueue } from "@supersolutions/super-harness-core";

export type MemoryManagerFailure = "load" | "save" | "delete" | "restore" | "accept";

export type MemoryManagerSnapshot = {
  /** Newest first, as the store lists them. */
  entries: readonly MemoryEntry[];
  /** `loading` only before the first list has come back; a refresh keeps showing what is there. */
  status: "loading" | "ready" | "error";
  /** What the last action could not do, until the next one succeeds. */
  failure: MemoryManagerFailure | null;
  /** What the last delete (`one`) or clear (`all`) took away, while it can still be undone. */
  removed: { kind: "one" | "all"; entries: readonly MemoryEntry[] } | null;
  /** Facts a memory extractor proposed and is waiting on the person for (`options.suggestions`). Oldest first. */
  suggestions: readonly MemorySuggestion[];
};

export type MemoryManager = {
  get(): MemoryManagerSnapshot;
  /** Listening starts the first list and the store subscription; the last unsubscribe stops them. */
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  /** Replace a fact's words (it becomes `source: "user"`). An empty value is refused: forgetting is `remove`. A shared fact is read-only. */
  update(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  /** Forget everything in scope (shared facts stay: they are not this scope's). Undoable until the next change. */
  clear(): Promise<void>;
  /** Put back what the last delete or clear took away. */
  undo(): Promise<void>;
  /** Let the last delete or clear stand (hides an undo bar). */
  dismissUndo(): void;
  /** Keep a suggested fact: it is written and leaves the suggestions. */
  acceptSuggestion(id: string): Promise<void>;
  /** Drop a suggested fact; it is not proposed again. */
  dismissSuggestion(id: string): void;
};

export type MemoryManagerOptions = {
  /** Host scoping passed to every store call (a user id, a workspace), as the agent passes it. */
  vars?: Record<string, unknown>;
  /** A memory extractor's approval queue (`createMemoryExtractor({ approval: "queue" }).suggestions`). */
  suggestions?: MemorySuggestionQueue;
};

export function createMemoryManager(store: MemoryStore, options: MemoryManagerOptions = {}): MemoryManager {
  const { vars, suggestions: queue } = options;
  let snapshot: MemoryManagerSnapshot = { entries: [], status: "loading", failure: null, removed: null, suggestions: queue?.list(vars) ?? [] };
  let unwatchQueue: (() => void) | undefined;
  const listeners = new Set<() => void>();
  let unwatch: (() => void) | undefined;
  // Lists can come back out of order; only the newest one asked for may land.
  let asked = 0;

  const emit = (next: Partial<MemoryManagerSnapshot>) => {
    snapshot = { ...snapshot, ...next };
    for (const listener of [...listeners]) listener();
  };

  const refresh = async () => {
    const ticket = ++asked;
    try {
      const entries = await store.list(vars);
      if (ticket !== asked) return;
      emit({ entries, status: "ready", failure: snapshot.failure === "load" ? null : snapshot.failure });
    } catch {
      if (ticket !== asked) return;
      emit({ status: snapshot.status === "loading" ? "error" : snapshot.status, failure: "load" });
    }
  };

  /** Runs an edit, records whether it failed, and lists again either way: the truth is the store's. */
  const act = async (failure: MemoryManagerFailure, work: () => Promise<void>, after: Partial<MemoryManagerSnapshot> = {}) => {
    try {
      await work();
      emit({ failure: null, ...after });
    } catch {
      emit({ failure });
    }
    await refresh();
  };

  const putBack = async (entries: readonly MemoryEntry[]) => {
    if (store.restore) return store.restore(entries, vars);
    // `set` stamps the time, so the oldest goes first and the order among them survives.
    for (const e of [...entries].sort((a, b) => a.updatedAt - b.updatedAt)) await store.set(e.key, e.value, vars, e.source ? { source: e.source } : undefined);
  };
  const isShared = (key: string) => snapshot.entries.some((e) => e.key === key && e.source === "shared");

  return {
    get: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        unwatch = store.subscribe?.(() => void refresh());
        unwatchQueue = queue?.subscribe(() => emit({ suggestions: queue.list(vars) }));
        if (queue) snapshot = { ...snapshot, suggestions: queue.list(vars) };
        void refresh();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          unwatch?.();
          unwatch = undefined;
          unwatchQueue?.();
          unwatchQueue = undefined;
        }
      };
    },
    refresh,
    async update(key, value) {
      const words = value.trim();
      if (!words || isShared(key)) return;
      await act("save", () => store.set(key, words, vars, { source: "user" }), { removed: null });
    },
    async remove(key) {
      const entry = snapshot.entries.find((e) => e.key === key);
      if (entry?.source === "shared") return;
      await act("delete", () => store.remove(key, vars), { removed: entry ? { kind: "one", entries: [entry] } : null });
    },
    async clear() {
      // What is in the store now, not only what was last shown: a fact the model wrote a moment ago goes too.
      let entries: readonly MemoryEntry[] = snapshot.entries;
      try {
        entries = await store.list(vars);
      } catch {
        // Fall back to what is on screen.
      }
      entries = entries.filter((e) => e.source !== "shared");
      if (!entries.length) return;
      await act(
        "delete",
        async () => {
          for (const e of entries) await store.remove(e.key, vars);
        },
        { removed: { kind: "all", entries } },
      );
    },
    async undo() {
      const removed = snapshot.removed;
      if (!removed) return;
      await act("restore", () => putBack(removed.entries), { removed: null });
    },
    dismissUndo() {
      if (snapshot.removed) emit({ removed: null });
    },
    async acceptSuggestion(id) {
      if (!queue) return;
      await act("accept", () => queue.accept(id, vars), { removed: null });
      emit({ suggestions: queue.list(vars) });
    },
    dismissSuggestion(id) {
      if (!queue) return;
      queue.dismiss(id, vars);
      emit({ suggestions: queue.list(vars) });
    },
  };
}

/** One `remember` call the conversation can point at: a fact saved, or a fact forgotten. */
export type MemoryNote = { callId: string; type: "remembered"; key: string; value: string } | { callId: string; type: "forgot"; key: string };

type ToolResultPart = Extract<ContentPart, { type: "tool-result" }>;

/**
 * The `remember` calls among a turn's tool results that finished and changed memory. Read from the
 * result the tool returned (`{ ok, remembered }` or `{ ok, forgot }`), so a call that was refused, is
 * still running, or failed says nothing. A provider that prefixes tool names ("functions.remember")
 * is still recognised.
 */
export function memoryNotesOf(results: readonly ContentPart[]): MemoryNote[] {
  const notes: MemoryNote[] = [];
  for (const part of results) {
    if (part.type !== "tool-result") continue;
    const r = part as ToolResultPart;
    if (r.failure || !(r.name === "remember" || r.name.endsWith(".remember"))) continue;
    const output = r.output as { ok?: unknown; remembered?: { key?: unknown; value?: unknown }; forgot?: unknown } | null | undefined;
    if (!output || typeof output !== "object" || output.ok !== true) continue;
    const saved = output.remembered;
    if (saved && typeof saved.key === "string" && typeof saved.value === "string") {
      notes.push({ callId: r.callId, type: "remembered", key: saved.key, value: saved.value });
    } else if (typeof output.forgot === "string") {
      notes.push({ callId: r.callId, type: "forgot", key: output.forgot });
    }
  }
  return notes;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `Today 14:05`, `Yesterday 09:30`, or the date. 24-hour, so it reads the same in every language. */
export function memoryTime(at: number, labels: Pick<Labels, "today" | "yesterday">, now = Date.now()): string {
  const d = new Date(at);
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(new Date(now)) - midnight(d)) / 86_400_000);
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (days === 0) return `${labels.today} ${clock}`;
  if (days === 1) return `${labels.yesterday} ${clock}`;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
