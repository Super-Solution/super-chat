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
import type { ContextSource, ContextSourceInput } from "../context/types.js";
import type { ToolDefinition } from "../tools/types.js";

/**
 * Who wrote a fact: the model (`remember`), the person (a memory screen), the host's starting
 * facts (`seed`), or a read-only layer shared by every scope (`shared`, see `scopedMemoryStore`).
 * Optional everywhere: a fact written before this existed, or by a store that does not keep it,
 * simply has no source.
 */
export type MemoryEntrySource = "model" | "user" | "seed" | "shared";

export type MemoryEntry = {
  /** Stable slug ("preferred-language"), so a fact updates instead of duplicating. */
  key: string;
  value: string;
  updatedAt: number;
  /** Who wrote it. Absent when unknown. */
  source?: MemoryEntrySource;
};

/** What a writer may say about a write. A store that does not keep it ignores it. */
export type MemoryWriteMeta = { source?: MemoryEntrySource };

/** Starting facts: `{ key: value }` or a list, first one listed first. */
export type MemorySeed = Readonly<Record<string, string>> | readonly { key: string; value: string }[];

export type MemoryStoreOptions = {
  /** Total facts kept before the oldest is evicted. Default 500. */
  maxEntries?: number;
  /**
   * Facts the store starts with, marked `source: "seed"`. Written once, into a store that has never
   * been written (a fresh in-memory store; a localStorage key that does not exist yet), so a fact
   * the person edited or deleted is never brought back.
   */
  seed?: MemorySeed;
};

export type MemoryStore = {
  /** `vars` carries host scoping (user id, workspace) — the store decides what it means. */
  list(vars?: Record<string, unknown>): Promise<MemoryEntry[]>;
  /** `meta.source` says who wrote it; stores that keep it return it on the entry. */
  set(key: string, value: string, vars?: Record<string, unknown>, meta?: MemoryWriteMeta): Promise<void>;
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
 * The `vars` key that marks a turn as part of a temporary chat. `AgentClient` sets it while its
 * thread is temporary; a runner on a server receives it in `vars` like any other. Every memory
 * piece reads it: the source injects nothing, `remember` refuses, recall finds nothing, and a
 * memory extractor proposes nothing.
 */
export const TEMPORARY_CHAT_VAR = "superchat.temporary";

/** Whether these `vars` belong to a temporary chat (see `TEMPORARY_CHAT_VAR`). */
export function isTemporaryChat(vars: Record<string, unknown> | undefined | null): boolean {
  return vars?.[TEMPORARY_CHAT_VAR] === true;
}

/** What the `remember` tool says in a temporary chat. */
const TEMPORARY_REFUSAL = "This is a temporary chat: memory is off, so nothing was saved or forgotten. Tell the user if they asked you to remember something.";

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
export const MEMORY_MAX_KEY_CHARS = 100;
export const MEMORY_MAX_VALUE_CHARS = 2000;
const MAX_KEY_CHARS = MEMORY_MAX_KEY_CHARS;
const MAX_VALUE_CHARS = MEMORY_MAX_VALUE_CHARS;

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

const SOURCES: readonly string[] = ["model", "user", "seed", "shared"];

/** Only well-formed entries are put back: `restore` takes what a reader hands it. */
export const isMemoryEntry = (e: unknown): e is MemoryEntry =>
  typeof e === "object" && e !== null &&
  typeof (e as MemoryEntry).key === "string" && typeof (e as MemoryEntry).value === "string" &&
  typeof (e as MemoryEntry).updatedAt === "number" && Number.isFinite((e as MemoryEntry).updatedAt);
const isEntry = isMemoryEntry;

/** A clean copy: the four known fields, `source` only when it is one of the known ones. */
const entryOf = (key: string, value: string, updatedAt: number, source?: unknown): MemoryEntry =>
  typeof source === "string" && SOURCES.includes(source) ? { key, value, updatedAt, source: source as MemoryEntrySource } : { key, value, updatedAt };

/**
 * A seed as entries, first one newest so the list reads in the order it was written. Blank keys and
 * values are skipped.
 */
export function seedEntries(seed: MemorySeed, now = Date.now()): MemoryEntry[] {
  const pairs = Array.isArray(seed)
    ? (seed as readonly { key: string; value: string }[]).map((e) => [e?.key, e?.value] as const)
    : Object.entries(seed as Record<string, string>);
  const out: MemoryEntry[] = [];
  for (const [key, value] of pairs) {
    if (typeof key !== "string" || !key.trim() || typeof value !== "string" || !value.trim()) continue;
    out.push({ key, value, updatedAt: now - out.length, source: "seed" });
  }
  return out;
}

/**
 * Write a seed into any store, for the scope `vars` names, when that scope lists nothing. For a
 * store you wrote yourself; the built-in stores take `seed` as an option, which is stricter (it
 * never seeds again after the person clears everything). Returns whether it wrote.
 */
export async function seedMemory(store: MemoryStore, seed: MemorySeed, vars?: Record<string, unknown>): Promise<boolean> {
  if ((await store.list(vars)).length) return false;
  const entries = seedEntries(seed);
  if (!entries.length) return false;
  if (store.restore) await store.restore(entries, vars);
  else for (const e of [...entries].reverse()) await store.set(e.key, e.value, vars, { source: "seed" });
  return true;
}

export function createMemoryMemoryStore(opts: MemoryStoreOptions = {}): MemoryStore {
  const cap = opts.maxEntries ?? DEFAULT_STORE_CAP;
  const entries = new Map<string, MemoryEntry>();
  if (opts.seed) for (const e of seedEntries(opts.seed)) entries.set(e.key, e);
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
    async set(key, value, _vars, meta) {
      entries.set(key, entryOf(key, value, Date.now(), meta?.source));
      trim();
      feed.notify();
    },
    async remove(key) {
      if (entries.delete(key)) feed.notify();
    },
    async restore(restored) {
      for (const e of restored) if (isEntry(e)) entries.set(e.key, entryOf(e.key, e.value, e.updatedAt, e.source));
      trim();
      feed.notify();
    },
    subscribe: feed.subscribe,
  };
}

/** localStorage-backed store — same defensiveness as the job/file stores. */
export function createLocalMemoryStore(storageKey = "superchat:memory", opts: MemoryStoreOptions = {}): MemoryStore {
  const cap = opts.maxEntries ?? DEFAULT_STORE_CAP;
  const read = (): Record<string, MemoryEntry> => {
    try {
      const raw = globalThis.localStorage?.getItem(storageKey) ?? null;
      // Never written: the seed is the starting point, written now so it is seeded exactly once.
      // Once the key exists (even as `{}` after a clear) the seed is never applied again.
      if (raw === null && opts.seed) {
        const seeded = Object.create(null) as Record<string, MemoryEntry>;
        for (const e of seedEntries(opts.seed)) seeded[e.key] = e;
        write(seeded);
        return seeded;
      }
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
    async set(key, value, _vars, meta) {
      const all = read();
      all[key] = entryOf(key, value, Date.now(), meta?.source);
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
      for (const e of restored) if (isEntry(e)) all[e.key] = entryOf(e.key, e.value, e.updatedAt, e.source);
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
  /** The line above the facts. `""` leaves it out. */
  header?: string;
  /** The line below the facts. `""` leaves it out. */
  footer?: string;
  /**
   * Draw the whole layer yourself from the (ranked, capped) entries. Return `""` to contribute
   * nothing this turn. `memoryLine(entry)` is the default's one-line, length-bounded rendering of a
   * fact; use it, or keep its guarantees, since a raw newline in a value reads as more facts.
   */
  format?: (entries: readonly MemoryEntry[], input: ContextSourceInput) => string;
  /**
   * Reorder (or filter) the stored facts before the cap, e.g. by relevance to `input.query`.
   * Default: newest first, as the store lists them. `rankMemoryByQuery` is a small lexical one.
   */
  rank?: (entries: readonly MemoryEntry[], input: ContextSourceInput) => readonly MemoryEntry[] | Promise<readonly MemoryEntry[]>;
};

/** A fact is one line of the layer: a newline inside it would read as further entries or as instructions. */
const oneLine = (text: unknown): string => String(text).replace(/\s*[\r\n]+\s*/g, " ");
const clip = (text: unknown): string => {
  const value = String(text);
  return value.length > MAX_VALUE_CHARS ? `${value.slice(0, MAX_VALUE_CHARS)}…` : value;
};

/** One fact as the default layer writes it: `- key: value`, on one line, the value bounded. */
export function memoryLine(entry: Pick<MemoryEntry, "key" | "value">): string {
  return `- ${oneLine(entry.key)}: ${oneLine(clip(entry.value))}`;
}

export const DEFAULT_MEMORY_HEADER = "Things you remember about this user, from earlier conversations:";
export const DEFAULT_MEMORY_FOOTER = "Apply them without re-asking. Update them with the `remember` tool when they change.";

/** Words of two or more letters, and for CJK runs their two-character pieces. */
export function memoryTerms(text: string): string[] {
  const out: string[] = [];
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(word)) {
      const chars = [...word];
      if (chars.length === 1) out.push(word);
      for (let i = 0; i + 1 < chars.length; i += 1) out.push(chars[i]! + chars[i + 1]!);
    } else if (word.length >= 2) out.push(word);
  }
  return out;
}

/**
 * A small relevance order: facts sharing more words with `query` (key and value; CJK by
 * two-character pieces) first, ties kept in the order given (newest first). Nothing is dropped.
 * Meant as a `rank` for `createMemorySource` or `createRecallTool`; swap in embeddings if you have them.
 */
export function rankMemoryByQuery<T extends Pick<MemoryEntry, "key" | "value">>(entries: readonly T[], query: string): T[] {
  const wanted = new Set(memoryTerms(query));
  if (!wanted.size) return [...entries];
  const score = (e: T) => {
    let n = 0;
    for (const t of new Set(memoryTerms(`${e.key.replace(/[-_]/g, " ")} ${e.value}`))) if (wanted.has(t)) n += 1;
    return n;
  };
  return entries.map((e, i) => ({ e, i, s: score(e) })).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.e);
}

/** The read half: remembered facts as a context layer, every turn. */
export function createMemorySource(store: MemoryStore, opts: MemorySourceOptions = {}): ContextSource {
  const id = opts.id ?? "memory";
  return {
    id,
    async run(input) {
      // A temporary chat reads no memory (and costs no store call).
      if (isTemporaryChat(input.vars)) return {};
      const listed = await store.list(input.vars);
      const ranked = opts.rank ? await opts.rank(listed, input) : listed;
      const entries = ranked.slice(0, opts.maxEntries ?? 50);
      if (!entries.length) return {};
      const header = opts.header ?? DEFAULT_MEMORY_HEADER;
      const footer = opts.footer ?? DEFAULT_MEMORY_FOOTER;
      const text = opts.format
        ? opts.format(entries, input)
        : [...(header ? [header] : []), ...entries.map(memoryLine), ...(footer ? [footer] : [])].join("\n");
      if (!text) return {};
      return {
        layers: [
          {
            id,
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

export type RememberToolOptions = {
  /** Default `remember`. The conversation's "Remembered" note recognises only that name. */
  name?: string;
  description?: string;
  /** Longest key accepted. Default 100. */
  maxKeyChars?: number;
  /** Longest value accepted. Default 2000; the memory layer clips anything longer at 2000. */
  maxValueChars?: number;
  /**
   * Which keys the model may write. A list is also sent to the model as the schema's `enum`. A
   * function returns `true` to accept, `false` to refuse, or a string: the refusal the model reads.
   */
  allowKeys?: readonly string[] | ((key: string) => boolean | string);
  /** Whether `value: null` forgets a fact. Default true. */
  forget?: boolean;
  /**
   * Ask the person before each write: the tool becomes `side: "confirm"`, so the runtime shows an
   * approval card (and, with nobody to ask, does not write). Default false: `side: "write"`.
   */
  requireApproval?: boolean;
};

const DEFAULT_REMEMBER_DESCRIPTION =
  "Save a durable fact about the user for future conversations — a preference, a standing constraint, a correction. " +
  "Use a stable key so updating a fact replaces it instead of duplicating it. " +
  "Pass value: null to forget a fact. Do NOT store conversation history or anything the user would not expect to be remembered.";

/** The write half: the model saves/updates/forgets a fact, visibly. */
export function createRememberTool(store: MemoryStore, opts: RememberToolOptions = {}): ToolDefinition {
  const maxKey = opts.maxKeyChars ?? MAX_KEY_CHARS;
  const maxValue = opts.maxValueChars ?? MAX_VALUE_CHARS;
  const canForget = opts.forget ?? true;
  const allowList = Array.isArray(opts.allowKeys) ? (opts.allowKeys as readonly string[]) : undefined;
  const allowFn = typeof opts.allowKeys === "function" ? opts.allowKeys : undefined;
  const description =
    opts.description ??
    (canForget ? DEFAULT_REMEMBER_DESCRIPTION : DEFAULT_REMEMBER_DESCRIPTION.replace(" Pass value: null to forget a fact.", ""));
  const keyAllowed = (key: string): true | string => {
    if (allowList && !allowList.includes(key)) return `\`key\` must be one of: ${allowList.join(", ")}.`;
    if (allowFn) {
      let verdict: boolean | string;
      try {
        verdict = allowFn(key);
      } catch {
        verdict = false;
      }
      if (typeof verdict === "string") return verdict;
      if (!verdict) return `\`${key}\` is not a key this agent may remember.`;
    }
    return true;
  };
  const tool: ToolDefinition = {
    name: opts.name ?? "remember",
    side: opts.requireApproval ? "confirm" : "write",
    description,
    inputSchema: {
      type: "object",
      required: canForget ? ["key"] : ["key", "value"],
      properties: {
        key: allowList
          ? { type: "string", enum: [...allowList], description: "Which fact this is." }
          : { type: "string", description: 'Stable slug, e.g. "preferred-language".' },
        value: canForget
          ? { type: ["string", "null"], description: "The fact to remember, or null to forget the key." }
          : { type: "string", description: "The fact to remember." },
      },
      additionalProperties: false,
    },
    async execute(input, ctx) {
      const { key, value } = (input ?? {}) as { key?: unknown; value?: unknown };
      const invalid = (error: string) => ({ output: { ok: false, error }, failure: "invalid-input" as const });
      if (isTemporaryChat(ctx.vars)) return { output: { ok: false, temporary: true, error: TEMPORARY_REFUSAL }, failure: "denied" as const };
      if (typeof key !== "string" || !key.trim()) return invalid("`key` is required.");
      if (key.length > maxKey) return invalid(`\`key\` is too long (${key.length} characters, at most ${maxKey}). Use a short slug.`);
      const allowed = keyAllowed(key);
      if (allowed !== true) return invalid(allowed);
      if (value != null && typeof value !== "string") return invalid(canForget ? "`value` must be a string, or null to forget the key." : "`value` must be a string.");
      if (typeof value === "string" && value.length > maxValue) {
        return invalid(`\`value\` is too long (${value.length} characters, at most ${maxValue}). Remember the fact in a sentence or two.`);
      }
      if (value == null || value === "") {
        if (!canForget) return invalid("`value` is required: this agent cannot forget facts.");
        await store.remove(key, ctx.vars);
        return { output: { ok: true, forgot: key } };
      }
      await store.set(key, value, ctx.vars, { source: "model" });
      return { output: { ok: true, remembered: { key, value } } };
    },
  };
  if (opts.requireApproval) {
    tool.approval = (input) => {
      const { key, value } = (input ?? {}) as { key?: unknown; value?: unknown };
      const k = typeof key === "string" ? key : "";
      if (typeof value === "string" && value) {
        return { title: "Remember this?", description: value, summary: k ? [{ label: "Key", value: k }] : undefined, confirmLabel: "Remember" };
      }
      return { title: "Forget this?", description: k ? `The fact “${k}” will be forgotten.` : undefined, confirmLabel: "Forget" };
    };
  }
  return tool;
}

export type RecallToolOptions = {
  /** Default `recallMemory`. */
  name?: string;
  description?: string;
  /** Most facts returned per call. Default 5. */
  limit?: number;
  /** Order the facts for the call's `about` before the limit. Default: newest first. */
  rank?: (entries: readonly MemoryEntry[], about: string) => readonly MemoryEntry[] | Promise<readonly MemoryEntry[]>;
  /** Live-only placeholder while it runs, as on any tool. */
  loading?: ToolDefinition["loading"];
  /** How a call reads in the transcript. Default: "Recall memory" and the count. */
  display?: ToolDefinition["display"];
};

/**
 * The read half as a tool: the model asks for what it remembers when it needs it, instead of (or as
 * well as) having every fact in context. Input `{ about?, key? }`; `key` returns that one fact.
 * Output `{ memories: [{ key, value }] }`. A read: changes nothing.
 */
export function createRecallTool(store: MemoryStore, opts: RecallToolOptions = {}): ToolDefinition {
  const limit = Math.max(1, Math.floor(opts.limit ?? 5));
  return {
    name: opts.name ?? "recallMemory",
    side: "read",
    description: opts.description ?? "Read what you remember about the person, newest first. Pass `about` to bring the most relevant facts first, or `key` for one fact.",
    inputSchema: {
      type: "object",
      properties: {
        about: { type: "string", description: "What you want to recall, in a few words." },
        key: { type: "string", description: "One fact's key, to read just that fact." },
      },
      additionalProperties: false,
    },
    loading: opts.loading,
    display: opts.display ?? {
      label: () => "Recall memory",
      summary: (o) => {
        const n = (o as { memories?: unknown[] } | null)?.memories?.length ?? 0;
        return `${n} ${n === 1 ? "memory" : "memories"}`;
      },
    },
    async execute(input, ctx) {
      const { about, key } = (input ?? {}) as { about?: unknown; key?: unknown };
      if (isTemporaryChat(ctx.vars)) return { memories: [], temporary: true };
      const listed = await store.list(ctx.vars);
      let entries: readonly MemoryEntry[] = listed;
      if (typeof key === "string" && key) entries = listed.filter((e) => e.key === key);
      else if (opts.rank && typeof about === "string" && about.trim()) entries = await opts.rank(listed, about);
      return { memories: entries.slice(0, limit).map((e) => ({ key: e.key, value: clip(e.value) })) };
    },
  };
}
