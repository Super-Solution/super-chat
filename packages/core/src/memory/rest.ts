// A MemoryStore that lives on your server.
//
// The browser keeps nothing: every call is a request to a memory API, and the server decides whose
// facts they are from the request's own authentication, never from anything the browser says. The
// server half is `createMemoryHandler` in `@supersolutions/super-chat-server`, which speaks this
// contract:
//
//   GET    {baseUrl}               → MemoryEntry[]   newest first
//   PUT    {baseUrl}/{key}         ← { value, source? }
//   DELETE {baseUrl}/{key}
//   POST   {baseUrl}               ← { entries: MemoryEntry[] }   restore: put back, timestamps kept
//
// Unlike the REST thread store, a failure THROWS: memory screens show "could not save" and the
// context builder records a failed source, both of which need to know. A run is never taken down by
// it — the builder degrades a failed source to "no memory this turn", and the `remember` tool's
// failure is the model's to read.

import { isMemoryEntry, type MemoryEntry, type MemoryStore, type MemoryWriteMeta } from "./memory.js";

export type RestMemoryStoreOptions = {
  /** The memory API, e.g. `"/api/memory"`. */
  baseUrl: string;
  /** Default `globalThis.fetch`. */
  fetch?: typeof fetch;
  /**
   * Extra headers (auth, CSRF, a workspace id), or a function of the call's `vars` that returns
   * them. Whatever scope you send here is a hint the server must check against its own session.
   */
  headers?: Record<string, string> | ((vars?: Record<string, unknown>) => Record<string, string> | Promise<Record<string, string>>);
  /** Default `"same-origin"`. */
  credentials?: RequestCredentials;
};

export type RestMemoryStore = MemoryStore & {
  /** Tell this store's subscribers to re-read, e.g. after a push from your server says memory changed. */
  invalidate(): void;
};

export function createRestMemoryStore(options: RestMemoryStoreOptions): RestMemoryStore {
  const base = options.baseUrl.replace(/\/+$/, "");
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A broken reader is its own problem; the write already happened.
      }
    }
  };

  const call = async (op: string, url: string, init: RequestInit, vars?: Record<string, unknown>): Promise<Response> => {
    const doFetch = options.fetch ?? globalThis.fetch;
    const extra = typeof options.headers === "function" ? await options.headers(vars) : (options.headers ?? {});
    const res = await doFetch(url, {
      ...init,
      headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}), ...extra },
      credentials: options.credentials ?? "same-origin",
    });
    if (!res.ok) throw new Error(`Memory store ${op} failed: ${res.status}`);
    return res;
  };
  const keyUrl = (key: string) => `${base}/${encodeURIComponent(key)}`;

  return {
    async list(vars) {
      const res = await call("list", base, { method: "GET" }, vars);
      const body = (await res.json()) as unknown;
      const raw = Array.isArray(body) ? body : Array.isArray((body as { entries?: unknown })?.entries) ? (body as { entries: unknown[] }).entries : null;
      if (!raw) throw new Error("Memory store list failed: the response is not a list of entries.");
      return raw.filter(isMemoryEntry).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async set(key, value, vars, meta?: MemoryWriteMeta) {
      await call("set", keyUrl(key), { method: "PUT", body: JSON.stringify({ value, ...(meta?.source ? { source: meta.source } : {}) }) }, vars);
      notify();
    },
    async remove(key, vars) {
      await call("remove", keyUrl(key), { method: "DELETE" }, vars);
      notify();
    },
    async restore(entries: readonly MemoryEntry[], vars) {
      await call("restore", base, { method: "POST", body: JSON.stringify({ entries }) }, vars);
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    invalidate: notify,
  };
}
