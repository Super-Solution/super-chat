// Persistent cross-thread memory.
//
// The seam, not a database: `MemoryStore` is four async methods a host backs
// with anything (localStorage here, a row per user in production), and the two
// halves that plug it into the machinery that already exists —
//
//   READ  → `createMemorySource()`  a ContextSource injecting remembered facts
//           as a "memory" layer, under the same token budget and trace as
//           every other layer ("why does the model know that" stays answerable);
//   WRITE → `createRememberTool()`  a tool the model calls to save, update or
//           forget a fact — memory the USER can see forming, not a hidden
//           profile.
//
// Deliberately NOT persisted: conversation history (that is the ThreadStore's
// job) or derived context. Memory is small, structured, and cross-thread:
// preferences, standing facts, corrections.

import { estimateTokens } from "../tokens/estimate.js";
import type { ContextSource } from "../context/types.js";
import type { ToolDefinition } from "../tools/types.js";

export type MemoryEntry = {
  /** Stable slug ("preferred-language"), so a fact updates instead of duplicating. */
  key: string;
  value: string;
  updatedAt: number;
};

export type MemoryStore = {
  /** `vars` carries host scoping (user id, workspace) — the store decides what it means. */
  list(vars?: Record<string, unknown>): Promise<MemoryEntry[]>;
  set(key: string, value: string, vars?: Record<string, unknown>): Promise<void>;
  remove(key: string, vars?: Record<string, unknown>): Promise<void>;
  /**
   * Optional change notification, so a UI that lists the facts re-reads when the model (or another
   * tab) writes one. The same shape as `ToolRegistry.subscribe`: the listener carries no payload and
   * the reader calls `list()` again. A store without it still works; a memory screen over it
   * refreshes only after its own edits and when it is opened.
   */
  subscribe?(listener: () => void): () => void;
  /**
   * Optional: put entries back exactly as they were, `updatedAt` included — what "undo" after a
   * delete needs, since `set` stamps the current time and would move a restored fact to the top.
   * Without it a reader falls back to `set`, oldest first.
   */
  restore?(entries: readonly MemoryEntry[], vars?: Record<string, unknown>): Promise<void>;
};

/**
 * Total facts a store keeps before it starts evicting. Distinct from
 * `MemorySourceOptions.maxEntries` (below), which caps how many of the
 * stored facts are injected into a single turn's context — this cap bounds
 * the store itself so it doesn't grow forever.
 */
const DEFAULT_STORE_CAP = 500;

/**
 * A remembered fact is a slug and a sentence or two. These bound what the `remember` tool accepts and what one entry may add to a
 * turn: the memory layer is a single layer, and the context builder drops a layer that does not fit, so one oversized value would
 * switch every other remembered fact off with it.
 */
const MAX_KEY_CHARS = 100;
const MAX_VALUE_CHARS = 2000;

/** Most-recently-updated first, so a cap-and-slice keeps the freshest facts. */
function byRecency(a: MemoryEntry, b: MemoryEntry): number {
  return b.updatedAt - a.updatedAt;
}

/** The listener set both built-in stores share. A listener that throws must not stop the others. */
function changeFeed() {
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify(): void {
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch {
          // A broken reader is its own problem; the write already happened.
        }
      }
    },
    get size() {
      return listeners.size;
    },
  };
}

/** Only well-formed entries are put back: `restore` takes what a reader hands it. */
const isEntry = (e: unknown): e is MemoryEntry =>
  typeof e === "object" && e !== null &&
  typeof (e as MemoryEntry).key === "string" && typeof (e as MemoryEntry).value === "string" &&
  typeof (e as MemoryEntry).updatedAt === "number" && Number.isFinite((e as MemoryEntry).updatedAt);

export function createMemoryMemoryStore(opts: { maxEntries?: number } = {}): MemoryStore {
  const cap = opts.maxEntries ?? DEFAULT_STORE_CAP;
  const entries = new Map<string, MemoryEntry>();
  const feed = changeFeed();
  const trim = () => {
    if (entries.size > cap) {
      // Evict oldest-by-updatedAt beyond the cap, at write time — a store
      // that only trims at read time never actually shrinks.
      const overflow = [...entries.values()].sort(byRecency).slice(cap);
      for (const e of overflow) entries.delete(e.key);
    }
  };
  return {
    async list() {
      return [...entries.values()].sort(byRecency).map((e) => ({ ...e }));
    },
    async set(key, value) {
      entries.set(key, { key, value, updatedAt: Date.now() });
      trim();
      feed.notify();
    },
    async remove(key) {
      if (entries.delete(key)) feed.notify();
    },
    async restore(restored) {
      for (const e of restored) if (isEntry(e)) entries.set(e.key, { key: e.key, value: e.value, updatedAt: e.updatedAt });
      trim();
      feed.notify();
    },
    subscribe: feed.subscribe,
  };
}

/** localStorage-backed store — same defensiveness as the job/file stores. */
export function createLocalMemoryStore(storageKey = "superchat:memory", opts: { maxEntries?: number } = {}): MemoryStore {
  const cap = opts.maxEntries ?? DEFAULT_STORE_CAP;
  const read = (): Record<string, MemoryEntry> => {
    try {
      const raw = globalThis.localStorage?.getItem(storageKey) ?? null;
      const parsed = raw ? (JSON.parse(raw) as unknown) : {};
      // No prototype: a fact keyed "__proto__" must be stored like any other, not set the object's prototype and vanish.
      return typeof parsed === "object" && parsed !== null ? Object.assign(Object.create(null) as Record<string, MemoryEntry>, parsed) : Object.create(null);
    } catch {
      return Object.create(null);
    }
  };
  const write = (all: Record<string, MemoryEntry>) => {
    try {
      globalThis.localStorage?.setItem(storageKey, JSON.stringify(all));
    } catch {
      // Quota/private mode — a lost memory degrades to "not remembered".
    }
  };
  const trim = (all: Record<string, MemoryEntry>) => {
    const keys = Object.keys(all);
    if (keys.length > cap) {
      const overflow = keys.map((k) => all[k]!).sort(byRecency).slice(cap);
      for (const e of overflow) delete all[e.key];
    }
  };
  const feed = changeFeed();
  // Another tab writing the same key: the browser says so with a `storage` event, which never fires
  // in the tab that wrote. Listened to only while someone is subscribed.
  const onStorage = (event: { key?: string | null }) => {
    // `null` is `localStorage.clear()` in the other tab.
    if (event.key === storageKey || event.key === null) feed.notify();
  };
  type Listen = (type: "storage", listener: (event: { key?: string | null }) => void) => void;
  const target = globalThis as { addEventListener?: Listen; removeEventListener?: Listen };
  return {
    async list() {
      return Object.values(read()).sort(byRecency);
    },
    async set(key, value) {
      const all = read();
      all[key] = { key, value, updatedAt: Date.now() };
      trim(all);
      write(all);
      feed.notify();
    },
    async remove(key) {
      const all = read();
      if (!(key in all)) return;
      delete all[key];
      write(all);
      feed.notify();
    },
    async restore(restored) {
      const all = read();
      for (const e of restored) if (isEntry(e)) all[e.key] = { key: e.key, value: e.value, updatedAt: e.updatedAt };
      trim(all);
      write(all);
      feed.notify();
    },
    subscribe(listener) {
      if (feed.size === 0) target.addEventListener?.("storage", onStorage);
      const off = feed.subscribe(listener);
      return () => {
        off();
        if (feed.size === 0) target.removeEventListener?.("storage", onStorage);
      };
    },
  };
}

export type MemorySourceOptions = {
  id?: string;
  /** Budget-pressure priority; identity is 1000, skills ~800. */
  priority?: number;
  /** Cap on injected entries — memory must not crowd out the conversation. */
  maxEntries?: number;
};

/** A fact is one line of the layer: a newline inside it would read as further entries or as instructions. */
const oneLine = (text: unknown): string => String(text).replace(/\s*[\r\n]+\s*/g, " ");
const clip = (text: unknown): string => {
  const value = String(text);
  return value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS)}…` : value;
};

/** The read half: remembered facts as a context layer, every turn. */
export function createMemorySource(store: MemoryStore, opts: MemorySourceOptions = {}): ContextSource {
  return {
    id: opts.id ?? "memory",
    async run({ vars }) {
      const entries = (await store.list(vars)).slice(0, opts.maxEntries ?? 50);
      if (!entries.length) return {};
      const text = [
        "Things you remember about this user, from earlier conversations:",
        ...entries.map((e) => `- ${oneLine(e.key)}: ${oneLine(clip(e.value))}`),
        "Apply them without re-asking. Update them with the `remember` tool when they change.",
      ].join("\n");
      return {
        layers: [
          {
            id: opts.id ?? "memory",
            kind: "memory",
            text,
            tokens: estimateTokens(text),
            priority: opts.priority ?? 500,
          },
        ],
      };
    },
  };
}

/** The write half: the model saves/updates/forgets a fact, visibly. */
export function createRememberTool(store: MemoryStore): ToolDefinition {
  return {
    name: "remember",
    side: "write",
    description:
      "Save a durable fact about the user for future conversations — a preference, a standing constraint, a correction. " +
      "Use a stable key so updating a fact replaces it instead of duplicating it. " +
      "Pass value: null to forget a fact. Do NOT store conversation history or anything the user would not expect to be remembered.",
    inputSchema: {
      type: "object",
      required: ["key"],
      properties: {
        key: { type: "string", description: 'Stable slug, e.g. "preferred-language".' },
        value: { type: ["string", "null"], description: "The fact to remember, or null to forget the key." },
      },
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const { key, value } = (input ?? {}) as { key?: unknown; value?: unknown };
      const invalid = (error: string) => ({ output: { ok: false, error }, failure: "invalid-input" as const });
      if (typeof key !== "string" || !key.trim()) return invalid("`key` is required.");
      if (key.length > MAX_KEY_CHARS) return invalid(`\`key\` is too long (${key.length} characters, at most ${MAX_KEY_CHARS}). Use a short slug.`);
      if (value != null && typeof value !== "string") return invalid("`value` must be a string, or null to forget the key.");
      if (typeof value === "string" && value.length > MAX_VALUE_CHARS) {
        return invalid(`\`value\` is too long (${value.length} characters, at most ${MAX_VALUE_CHARS}). Remember the fact in a sentence or two.`);
      }
      if (value == null || value === "") {
        await store.remove(key, ctx.vars);
        return { output: { ok: true, forgot: key } };
      }
      await store.set(key, value, ctx.vars);
      return { output: { ok: true, remembered: { key, value } } };
    },
  };
}
