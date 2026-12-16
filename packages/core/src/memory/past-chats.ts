// Reference to past chats.
//
// What ChatGPT calls "reference chat history": the model sees short summaries of the person's
// earlier conversations that bear on what they are asking now, without the person having saved
// anything. The parts:
//
//   INDEX  → `createPastChatIndex()`   one summary per thread, made by a summarizer the host (or
//            the default summarizer) supplies, embedded and kept in a `VectorIndex` per user;
//   READ   → `createPastChatsSource()` the most relevant summaries for this turn's query, within a
//            token budget, as a context layer that names each thread (id, title, date) and tells
//            the host which threads it referenced, so a UI can say "referenced past chats";
//   TOOL   → `createPastChatSearchTool()` the same search, when the model decides to look.
//
// Deliberately not here: the summarizer itself (a `ThreadSummarizer` is passed in, and
// `fromSummarizer` adapts the compaction `Summarizer`), and when to index (the host calls
// `indexThread` after a thread settles, or `sync(threadStore)` on load or on switching threads).
// Without an embedder the index is lexical, and with one a failing embedder falls back to lexical:
// referencing past chats degrades, it never fails a turn.

import { pathTo } from "../content/branching.js";
import type { Message } from "../content/types.js";
import type { Summarizer } from "../context/compaction.js";
import type { ContextSource, ContextSourceInput } from "../context/types.js";
import { cosineSimilarity, type Embedder } from "../retrieval/embedding.js";
import { createMemoryVectorIndex, DEFAULT_VECTOR_NAMESPACE, type VectorIndex } from "../retrieval/vector.js";
import type { StoredThread, ThreadStore } from "../runtime/threads.js";
import { estimateTokens } from "../tokens/estimate.js";
import type { ToolDefinition } from "../tools/types.js";

type Vars = Record<string, unknown>;

/** Turns one stored thread into the text that represents it in the index. Return `""` to leave it out. */
export type ThreadSummarizer = (thread: StoredThread, opts: { signal?: AbortSignal; vars: Vars }) => Promise<string> | string;

/** One indexed thread. */
export type PastChatRecord = {
  threadId: string;
  title?: string;
  summary: string;
  createdAt: number;
  /** The thread's `meta.updatedAt` when it was indexed: a newer save means re-index. */
  updatedAt: number;
  /** The thread's first message, so the conversation in progress can be told apart from its own index entry. */
  firstMessageId?: string;
};

export type PastChatHit = PastChatRecord & { score: number };

export type PastChatIndexOptions = {
  /** Default `threadDigest`: the title and the person's own messages, no model call. */
  summarize?: ThreadSummarizer;
  /** Without one the index is lexical (shared words, CJK by two-character pieces). */
  embedder?: Embedder;
  /** Where vectors live. Default: `createMemoryVectorIndex()`. Unused without an embedder. */
  index?: VectorIndex;
  /**
   * Whose index a call reads and writes, from `vars` (`vars => vars.userId`). Return nothing and a
   * search finds nothing and a write throws. Without this option everyone shares one index, which
   * is only right for a single-user app.
   */
  scope?: (vars: Vars) => string | undefined | null;
  /** Per-thread opt-out: return false and the thread is not indexed (and is removed if it was). */
  shouldIndex?: (thread: StoredThread, vars: Vars) => boolean;
  /** Longest summary kept, in characters. Default 1500. */
  maxSummaryChars?: number;
  /** Lowest cosine similarity a vector hit needs. Default 0.3. */
  minScore?: number;
  /** Told when the embedder or summarizer fails. */
  onError?: (error: unknown, context: { threadId?: string; phase: "summarize" | "embed" | "search" }) => void;
};

export type PastChatSearchOptions = {
  vars?: Vars;
  signal?: AbortSignal;
  /** Most hits. Default 3. */
  limit?: number;
  /** Leave these threads out (the one in progress). */
  excludeThreadIds?: readonly string[];
  /** Leave out the thread whose first message has this id (the one in progress, when its id is unknown). */
  excludeFirstMessageId?: string;
};

export type PastChatSyncResult = { indexed: string[]; skipped: string[]; removed: string[] };

export type PastChatIndex = {
  /** Summarize and index one thread, unless the index already has this version of it. Returns whether it (re)indexed. */
  indexThread(thread: StoredThread, opts?: { vars?: Vars; signal?: AbortSignal }): Promise<boolean>;
  removeThread(threadId: string, opts?: { vars?: Vars }): Promise<void>;
  /**
   * Bring the index in line with a thread store: index threads that are new or changed (newest
   * first, at most `limit`), drop threads the store no longer has. `exclude` skips threads (the one
   * open now, a temporary chat).
   */
  sync(threads: ThreadStore, opts?: { vars?: Vars; signal?: AbortSignal; exclude?: readonly string[]; limit?: number }): Promise<PastChatSyncResult>;
  search(query: string, opts?: PastChatSearchOptions): Promise<PastChatHit[]>;
  /** What this process has indexed for a scope, newest first (a "chats I can reference" screen). */
  list(opts?: { vars?: Vars }): Promise<PastChatRecord[]>;
  /** Forget every thread of a scope. */
  clear(opts?: { vars?: Vars }): Promise<void>;
};

const NO_SCOPE = "No past-chat scope: the `scope` function returned nothing for these vars.";
const DEFAULT_MAX_SUMMARY = 1500;

const textOf = (m: Message): string =>
  m.parts
    .flatMap((p) => (p.type === "text" ? [p.text] : []))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

/** The active branch of a stored thread. A list with no parent pointers at all is read as already linear. */
const activePath = (thread: StoredThread): Message[] =>
  thread.headId === undefined || thread.messages.every((m) => m.parentId === undefined) ? thread.messages : pathTo(thread.messages, thread.headId);

/**
 * The default thread text, made without a model: the title, then what the person said, each
 * message on its own line, clipped to `maxChars`. Honest and cheap; a real summary is better.
 */
export function threadDigest(thread: StoredThread, maxChars = DEFAULT_MAX_SUMMARY): string {
  const lines: string[] = [];
  for (const m of activePath(thread)) {
    if (m.role !== "user") continue;
    const t = textOf(m);
    if (t) lines.push(`- ${t}`);
  }
  const body = lines.join("\n");
  return body.length > maxChars ? `${body.slice(0, maxChars - 1)}…` : body;
}

/** Use a compaction `Summarizer` (messages in, summary out) as a `ThreadSummarizer`, over the thread's active branch. */
export function fromSummarizer(summarizer: Summarizer): ThreadSummarizer {
  return (thread, { signal }) => summarizer(activePath(thread), signal);
}

/** Words of two or more letters, and for CJK runs their two-character pieces. */
function terms(text: string): string[] {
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

function lexicalScore(query: Set<string>, text: string): number {
  const own = new Set(terms(text));
  if (!own.size || !query.size) return 0;
  let shared = 0;
  for (const t of own) if (query.has(t)) shared += 1;
  return shared / Math.sqrt(own.size);
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export function createPastChatIndex(opts: PastChatIndexOptions = {}): PastChatIndex {
  const embedder = opts.embedder;
  const vectors = embedder ? (opts.index ?? createMemoryVectorIndex()) : undefined;
  const maxChars = Math.max(50, opts.maxSummaryChars ?? DEFAULT_MAX_SUMMARY);
  const summarize: ThreadSummarizer = opts.summarize ?? ((thread) => threadDigest(thread, maxChars));
  const minScore = opts.minScore ?? 0.3;
  // Per namespace, what this process knows: the lexical fallback reads it, `list` returns it.
  const records = new Map<string, Map<string, PastChatRecord>>();
  // Threads whose summary is known but whose vector is not yet written (the embedder failed).
  const unembedded = new Map<string, Set<string>>();

  const namespaceOf = (vars: Vars | undefined): string | undefined => {
    if (!opts.scope) return DEFAULT_VECTOR_NAMESPACE;
    const id = opts.scope(vars ?? {});
    return typeof id === "string" && id ? id : undefined;
  };
  const must = (vars: Vars | undefined) => {
    const ns = namespaceOf(vars);
    if (!ns) throw new Error(NO_SCOPE);
    return ns;
  };
  const recordsIn = (ns: string) => {
    let m = records.get(ns);
    if (!m) records.set(ns, (m = new Map()));
    return m;
  };
  const pendingIn = (ns: string) => {
    let s = unembedded.get(ns);
    if (!s) unembedded.set(ns, (s = new Set()));
    return s;
  };
  const metadataOf = (r: PastChatRecord) => ({
    threadId: r.threadId,
    ...(r.title ? { title: r.title } : {}),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    ...(r.firstMessageId ? { firstMessageId: r.firstMessageId } : {}),
  });
  const recordOf = (id: string, text: string, meta: Record<string, unknown> = {}): PastChatRecord => ({
    threadId: str(meta.threadId) ?? id,
    ...(str(meta.title) ? { title: str(meta.title)! } : {}),
    summary: text,
    createdAt: num(meta.createdAt) ?? 0,
    updatedAt: num(meta.updatedAt) ?? 0,
    ...(str(meta.firstMessageId) ? { firstMessageId: str(meta.firstMessageId)! } : {}),
  });

  /** Whether the index already holds this version of the thread (asking a persistent index when this process does not know). */
  async function current(ns: string, threadId: string, updatedAt: number): Promise<boolean> {
    const known = recordsIn(ns).get(threadId);
    if (known && known.updatedAt >= updatedAt) return true;
    if (!vectors?.get) return false;
    const [stored] = await vectors.get([threadId], { namespace: ns });
    if (!stored) return false;
    const record = recordOf(stored.id, stored.text, stored.metadata);
    recordsIn(ns).set(threadId, record);
    return record.updatedAt >= updatedAt;
  }

  async function embedInto(ns: string, list: readonly PastChatRecord[], signal?: AbortSignal): Promise<void> {
    if (!embedder || !vectors || !list.length) return;
    try {
      const vs = await embedder.embed(
        list.map((r) => `${r.title ? `${r.title}\n` : ""}${r.summary}`),
        { signal },
      );
      await vectors.upsert(
        list.map((r, i) => ({ id: r.threadId, vector: vs[i]!, text: r.summary, metadata: metadataOf(r) })),
        { namespace: ns, signal },
      );
      for (const r of list) pendingIn(ns).delete(r.threadId);
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") throw error;
      for (const r of list) pendingIn(ns).add(r.threadId);
      opts.onError?.(error, { threadId: list.length === 1 ? list[0]!.threadId : undefined, phase: "embed" });
    }
  }

  async function indexThread(thread: StoredThread, callOpts: { vars?: Vars; signal?: AbortSignal } = {}): Promise<boolean> {
    const vars = callOpts.vars ?? {};
    const ns = must(vars);
    const id = thread?.meta?.id;
    if (typeof id !== "string" || !id) return false;
    if (isTemporaryThread(thread) || (opts.shouldIndex && !opts.shouldIndex(thread, vars))) {
      await removeThread(id, { vars });
      return false;
    }
    if (await current(ns, id, thread.meta.updatedAt)) {
      // Known, but its vector never made it (an earlier embed failure): try again now.
      const known = recordsIn(ns).get(id);
      if (known && pendingIn(ns).has(id)) await embedInto(ns, [known], callOpts.signal);
      return false;
    }
    let summary: string;
    try {
      summary = String((await summarize(thread, { signal: callOpts.signal, vars })) ?? "").trim();
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") throw error;
      opts.onError?.(error, { threadId: id, phase: "summarize" });
      return false;
    }
    if (!summary) {
      await removeThread(id, { vars });
      return false;
    }
    if (summary.length > maxChars) summary = `${summary.slice(0, maxChars - 1)}…`;
    const record: PastChatRecord = {
      threadId: id,
      ...(thread.meta.title ? { title: thread.meta.title } : {}),
      summary,
      createdAt: thread.meta.createdAt,
      updatedAt: thread.meta.updatedAt,
      ...(activePath(thread)[0]?.id ? { firstMessageId: activePath(thread)[0]!.id } : {}),
    };
    recordsIn(ns).set(id, record);
    await embedInto(ns, [record], callOpts.signal);
    return true;
  }

  async function removeThread(threadId: string, callOpts: { vars?: Vars } = {}): Promise<void> {
    const ns = must(callOpts.vars);
    recordsIn(ns).delete(threadId);
    pendingIn(ns).delete(threadId);
    await vectors?.remove([threadId], { namespace: ns });
  }

  function lexical(ns: string, query: string, limit: number, keep: (r: PastChatRecord) => boolean): PastChatHit[] {
    const wanted = new Set(terms(query));
    return [...recordsIn(ns).values()]
      .filter(keep)
      .map((r) => ({ ...r, score: lexicalScore(wanted, `${r.title ?? ""} ${r.summary}`) }))
      .filter((h) => h.score > 0)
      .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
      .slice(0, limit);
  }

  return {
    indexThread,
    removeThread,
    async sync(threads, callOpts = {}) {
      const vars = callOpts.vars ?? {};
      const ns = must(vars);
      const limit = Math.max(0, Math.floor(callOpts.limit ?? 50));
      const skip = new Set(callOpts.exclude ?? []);
      const metas = [...(await threads.list())].sort((a, b) => b.updatedAt - a.updatedAt);
      const result: PastChatSyncResult = { indexed: [], skipped: [], removed: [] };
      const alive = new Set(metas.map((m) => m.id));
      for (const id of [...recordsIn(ns).keys()]) {
        if (!alive.has(id)) {
          await removeThread(id, { vars });
          result.removed.push(id);
        }
      }
      for (const meta of metas.slice(0, limit)) {
        if (skip.has(meta.id)) {
          result.skipped.push(meta.id);
          continue;
        }
        if ((await current(ns, meta.id, meta.updatedAt)) && !pendingIn(ns).has(meta.id)) {
          result.skipped.push(meta.id);
          continue;
        }
        const thread = await threads.load(meta.id);
        if (thread && (await indexThread(thread, { vars, signal: callOpts.signal }))) result.indexed.push(meta.id);
        else result.skipped.push(meta.id);
      }
      return result;
    },
    async search(query, callOpts = {}) {
      const ns = namespaceOf(callOpts.vars);
      if (!ns || !query.trim()) return [];
      const limit = Math.max(1, Math.floor(callOpts.limit ?? 3));
      const excluded = new Set(callOpts.excludeThreadIds ?? []);
      const keep = (r: PastChatRecord) => !excluded.has(r.threadId) && !(callOpts.excludeFirstMessageId && r.firstMessageId === callOpts.excludeFirstMessageId);
      if (embedder && vectors) {
        try {
          const [q] = await embedder.embed([query], { signal: callOpts.signal, vars: callOpts.vars });
          if (q) {
            // Room for the excluded ones, which may be among the nearest.
            const matches = await vectors.query(q, { namespace: ns, limit: limit + excluded.size + 1, minScore, signal: callOpts.signal });
            const hits = matches.map((m) => ({ ...recordOf(m.id, m.text, m.metadata), score: m.score })).filter(keep);
            // A summary this process holds but could not embed is still searchable: score it the same way.
            const pending = [...pendingIn(ns)].map((id) => recordsIn(ns).get(id)).filter((r): r is PastChatRecord => !!r && keep(r));
            if (pending.length) {
              try {
                const vs = await embedder.embed(pending.map((r) => `${r.title ? `${r.title}\n` : ""}${r.summary}`), { signal: callOpts.signal });
                pending.forEach((r, i) => {
                  const score = cosineSimilarity(q, vs[i]!);
                  if (score >= minScore && !hits.some((h) => h.threadId === r.threadId)) hits.push({ ...r, score });
                });
              } catch {
                /* still pending; the vector hits stand */
              }
            }
            return hits.sort((a, b) => b.score - a.score).slice(0, limit);
          }
        } catch (error) {
          if ((error as { name?: string })?.name === "AbortError") throw error;
          opts.onError?.(error, { phase: "search" });
        }
      }
      return lexical(ns, query, limit, keep);
    },
    async list(callOpts = {}) {
      const ns = namespaceOf(callOpts.vars);
      return ns ? [...recordsIn(ns).values()].sort((a, b) => b.updatedAt - a.updatedAt).map((r) => ({ ...r })) : [];
    },
    async clear(callOpts = {}) {
      const ns = must(callOpts.vars);
      const ids = [...recordsIn(ns).keys()];
      records.delete(ns);
      unembedded.delete(ns);
      if (vectors?.clear) await vectors.clear({ namespace: ns });
      else if (vectors && ids.length) await vectors.remove(ids, { namespace: ns });
    },
  };
}

/** What a turn referenced: enough for a UI to say "referenced 2 past chats" and link them. */
export type PastChatReference = { threadId: string; title?: string; updatedAt: number; score: number };

export type PastChatsSourceOptions = {
  id?: string;
  /** Budget-pressure priority; memory is 500, retrieval 400. Default 450. */
  priority?: number;
  /** Most threads referenced per turn. Default 3. */
  limit?: number;
  /** Most tokens the layer may take, summaries clipped to fit. Default 600. */
  maxTokens?: number;
  /** Skip queries shorter than this (greetings). Default 8 characters. */
  minQueryLength?: number;
  /**
   * Whether this turn may reference past chats, from `vars`. Default `pastChatsEnabled`: on unless
   * `vars.pastChats === false` or the chat is temporary, so a thread (or a person) opts out with one var.
   */
  enabled?: (vars: Vars) => boolean;
  /** The id of the thread in progress, left out of the results. Default `vars.threadId`. Its first message is matched too. */
  currentThreadId?: (input: ContextSourceInput) => string | undefined;
  /** The line above the summaries. */
  header?: string;
  /**
   * Told which threads went into the layer, for a "referenced past chats" note. Called before the
   * context is packed: a layer the budget then drops still reports here, so check the trace
   * (`past-chats` included) when that distinction matters.
   */
  onReference?: (refs: PastChatReference[], input: ContextSourceInput) => void;
};

export const DEFAULT_PAST_CHATS_HEADER =
  "Summaries of earlier conversations with this user that may bear on this message. They can be out of date; use them only when they help, and say so when you rely on one.";

/**
 * The var a temporary chat carries (`TEMPORARY_CHAT_VAR` in the temporary-chat work), spelled out
 * here so this module does not depend on it.
 */
const TEMPORARY_VAR = "superchat.temporary";

/**
 * `vars.pastChats === false`, `vars.temporaryChat === true` or a temporary chat's
 * `"superchat.temporary"` var turns past-chat reference off.
 */
export const pastChatsEnabled = (vars: Vars): boolean => vars.pastChats !== false && vars.temporaryChat !== true && vars[TEMPORARY_VAR] !== true;

/** A thread saved as temporary (`meta.temporary`) is never indexed. */
const isTemporaryThread = (thread: StoredThread): boolean => (thread.meta as { temporary?: unknown }).temporary === true;

const day = (ms: number) => (ms > 0 ? new Date(ms).toISOString().slice(0, 10) : "");

/** The read half: the most relevant past-chat summaries for this turn, cited by thread. */
export function createPastChatsSource(index: PastChatIndex, opts: PastChatsSourceOptions = {}): ContextSource {
  const id = opts.id ?? "past-chats";
  const enabled = opts.enabled ?? pastChatsEnabled;
  return {
    id,
    async run(input) {
      if (!enabled(input.vars ?? {})) return {};
      if (input.query.trim().length < (opts.minQueryLength ?? 8)) return {};
      const current = opts.currentThreadId ? opts.currentThreadId(input) : str(input.vars?.threadId);
      const hits = await index.search(input.query, {
        vars: input.vars,
        signal: input.signal,
        limit: opts.limit ?? 3,
        ...(current ? { excludeThreadIds: [current] } : {}),
        ...(input.messages[0]?.id ? { excludeFirstMessageId: input.messages[0].id } : {}),
      });
      if (!hits.length) return {};

      const header = opts.header ?? DEFAULT_PAST_CHATS_HEADER;
      let budget = Math.max(0, (opts.maxTokens ?? 600) - estimateTokens(header));
      const blocks: string[] = [];
      const refs: PastChatReference[] = [];
      for (const h of hits) {
        const label = `[${h.title ?? "Untitled chat"}] (thread ${h.threadId}${day(h.updatedAt) ? `, ${day(h.updatedAt)}` : ""})`;
        const room = budget - estimateTokens(label) - 2;
        if (room < 20) break;
        let summary = h.summary.trim();
        if (estimateTokens(summary) > room) {
          // Clip by characters in proportion, then make sure.
          summary = summary.slice(0, Math.max(1, Math.floor((summary.length * room) / estimateTokens(summary)) - 1));
          while (summary.length > 1 && estimateTokens(`${summary}…`) > room) summary = summary.slice(0, Math.floor(summary.length * 0.9));
          summary = `${summary}…`;
        }
        const block = `${label}\n${summary}`;
        budget -= estimateTokens(block) + 2;
        blocks.push(block);
        refs.push({ threadId: h.threadId, ...(h.title ? { title: h.title } : {}), updatedAt: h.updatedAt, score: h.score });
      }
      if (!blocks.length) return {};
      opts.onReference?.(refs, input);
      const text = [...(header ? [header] : []), ...blocks].join("\n\n");
      return { layers: [{ id, kind: "memory", text, tokens: estimateTokens(text), priority: opts.priority ?? 450 }] };
    },
  };
}

export type PastChatSearchToolOptions = {
  /** Default `searchPastChats`. */
  name?: string;
  description?: string;
  /** Most chats per call. Default 3. */
  limit?: number;
  /** As on the source. Off returns no chats and says why. */
  enabled?: (vars: Vars) => boolean;
  loading?: ToolDefinition["loading"];
  display?: ToolDefinition["display"];
};

/**
 * The read half as a tool, for "what did we decide last week about…". Input `{ query }`; output
 * `{ chats: [{ threadId, title, date, summary }] }`. A read: changes nothing. The thread in
 * progress (`vars.threadId`) is left out.
 */
export function createPastChatSearchTool(index: PastChatIndex, opts: PastChatSearchToolOptions = {}): ToolDefinition {
  const limit = Math.max(1, Math.floor(opts.limit ?? 3));
  const enabled = opts.enabled ?? pastChatsEnabled;
  return {
    name: opts.name ?? "searchPastChats",
    side: "read",
    description:
      opts.description ??
      "Search summaries of the user's earlier conversations with you. Use it when they refer to something discussed before, or when an earlier decision would change your answer.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: { query: { type: "string", description: "What to look for, in a few words." } },
      additionalProperties: false,
    },
    loading: opts.loading,
    display: opts.display ?? {
      label: () => "Search past chats",
      summary: (o) => {
        const n = (o as { chats?: unknown[] } | null)?.chats?.length ?? 0;
        return `${n} ${n === 1 ? "chat" : "chats"}`;
      },
    },
    async execute(input, ctx) {
      const { query } = (input ?? {}) as { query?: unknown };
      if (typeof query !== "string" || !query.trim()) return { output: { ok: false, error: "`query` is required." }, failure: "invalid-input" as const };
      if (!enabled(ctx.vars ?? {})) return { chats: [], note: "Referencing past chats is turned off for this conversation." };
      const current = str(ctx.vars?.threadId);
      const hits = await index.search(query, { vars: ctx.vars, signal: ctx.signal, limit, ...(current ? { excludeThreadIds: [current] } : {}) });
      return { chats: hits.map((h) => ({ threadId: h.threadId, ...(h.title ? { title: h.title } : {}), date: day(h.updatedAt), summary: h.summary })) };
    },
  };
}
