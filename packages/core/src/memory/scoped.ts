// Memory per user, workspace or agent.
//
// `MemoryStore` methods take `vars` and leave their meaning to the store; the two built-in stores
// ignore them. `scopedMemoryStore` gives them a meaning: `scope(vars)` names a scope, and each scope
// is its own store, made on first use by `create(scope)`. Each scope therefore keeps its own cap, its
// own seed (written once, into that scope), its own change feed. A host that already stores per user
// (a row per user in a database) can keep doing so and never needs this.
//
// `shared` is an optional layer under every scope: facts everyone's agent reads (a team's
// conventions, a product's defaults), listed after the scope's own and marked `source: "shared"`. It
// is read-only through this store: writes go to the scope, a scope's fact with the same key hides the
// shared one, and removing a key that exists only in `shared` does nothing.

import type { MemoryEntry, MemoryStore } from "./memory.js";

export type ScopedMemoryStoreOptions = {
  /**
   * Which scope a call belongs to, from the `vars` the agent runs with (`vars => vars.userId`).
   * `undefined`, `null` or `""` means no scope: reads see only `shared`, and writes throw, so facts
   * never land in a scope nobody named. Return a fallback such as `"guest"` to allow them.
   */
  scope: (vars: Record<string, unknown>) => string | undefined | null;
  /** The store for one scope, made once per scope id: `id => createLocalMemoryStore(\`app:memory:${id}\`)`. */
  create: (scope: string) => MemoryStore;
  /** Read-only facts listed under every scope's own. */
  shared?: MemoryStore;
};

export type ScopedMemoryStore = MemoryStore & {
  /** The store behind one scope (made if it does not exist yet), e.g. for an admin screen. */
  forScope(scope: string): MemoryStore;
};

const NO_SCOPE = "No memory scope: the `scope` function returned nothing for these vars.";

export function scopedMemoryStore(opts: ScopedMemoryStoreOptions): ScopedMemoryStore {
  const stores = new Map<string, MemoryStore>();
  const listeners = new Set<() => void>();
  const unwatch = new Map<MemoryStore, () => void>();

  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A broken reader is its own problem.
      }
    }
  };
  const watch = (store: MemoryStore) => {
    if (listeners.size && store.subscribe && !unwatch.has(store)) unwatch.set(store, store.subscribe(notify));
  };
  const forScope = (id: string): MemoryStore => {
    let store = stores.get(id);
    if (!store) {
      store = opts.create(id);
      stores.set(id, store);
      watch(store);
    }
    return store;
  };
  const scopeOf = (vars?: Record<string, unknown>): string | undefined => {
    const id = opts.scope(vars ?? {});
    return typeof id === "string" && id ? id : undefined;
  };
  const own = (vars?: Record<string, unknown>): MemoryStore => {
    const id = scopeOf(vars);
    if (!id) throw new Error(NO_SCOPE);
    return forScope(id);
  };

  return {
    forScope,
    async list(vars) {
      const id = scopeOf(vars);
      const mine = id ? await forScope(id).list(vars) : [];
      if (!opts.shared) return mine;
      const keys = new Set(mine.map((e) => e.key));
      const shared: MemoryEntry[] = (await opts.shared.list(vars))
        .filter((e) => !keys.has(e.key))
        .map((e) => ({ ...e, source: "shared" }));
      return [...mine, ...shared];
    },
    async set(key, value, vars, meta) {
      await own(vars).set(key, value, vars, meta);
    },
    async remove(key, vars) {
      await own(vars).remove(key, vars);
    },
    async restore(entries, vars) {
      const store = own(vars);
      const mine = entries.filter((e) => e?.source !== "shared");
      if (store.restore) return store.restore(mine, vars);
      for (const e of [...mine].sort((a, b) => a.updatedAt - b.updatedAt)) await store.set(e.key, e.value, vars, e.source ? { source: e.source } : undefined);
    },
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        for (const store of stores.values()) watch(store);
        if (opts.shared) watch(opts.shared);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          for (const off of unwatch.values()) off();
          unwatch.clear();
        }
      };
    },
  };
}
