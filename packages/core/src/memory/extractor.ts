// Background fact extraction: memory that forms without the model having to call `remember`.
//
// After a turn, off the critical path, a (cheap) model reads the last few messages and the facts
// already kept, and proposes facts worth keeping as structured output. Each proposal is then held to
// the same rules as the `remember` tool (key and value limits, `allowKeys`) and merged against what
// the store already has:
//
//   • keys are normalized ("Preferred Language" and "preferred_language" are one key);
//   • a proposal that says what a kept fact already says is dropped;
//   • a proposal about the same thing as a kept fact (same normalized key, or a key or value close
//     enough by word overlap) UPDATES that fact under its existing key instead of adding a second;
//   • a fact the person wrote or edited themselves (`source: "user"`) is never overwritten
//     automatically, and shared facts are never written.
//
// What survives is held, by default (`approval: "queue"`), as a suggestion the person accepts or
// dismisses (`MemoryPanel` shows them under "Suggested", 「建議記住」). With `approval: "auto"`, an
// opt-in, it is written straight away with `source: "model"`.
//
// A temporary chat (`isTemporaryChat(vars)`) is never read. Nothing here throws into a turn:
// `afterTurn` schedules and returns, and a failed extraction is reported to `onError` and dropped.

import type { Message } from "../content/types.js";
import type { NormalizedRequest, Provider } from "../providers/types.js";
import { summaryTranscriptLine } from "../context/summarizer.js";
import {
  isTemporaryChat,
  MEMORY_MAX_KEY_CHARS,
  MEMORY_MAX_VALUE_CHARS,
  memoryTerms,
  type MemoryEntry,
  type MemoryStore,
} from "./memory.js";

export type MemorySuggestion = {
  id: string;
  /** The key it would be written under (an existing fact's, when it updates one). */
  key: string;
  value: string;
  createdAt: number;
  /** The kept fact it would replace, when it updates one. */
  replaces?: { key: string; value: string };
};

/** Proposed facts waiting for the person. What `MemoryPanel` lists under "Suggested". */
export type MemorySuggestionQueue = {
  list(vars?: Record<string, unknown>): readonly MemorySuggestion[];
  /** Write it (as `source: "model"`) and take it off the queue. */
  accept(id: string, vars?: Record<string, unknown>): Promise<void>;
  /** Take it off the queue; the same fact is not proposed again while this extractor lives. */
  dismiss(id: string, vars?: Record<string, unknown>): void;
  subscribe(listener: () => void): () => void;
};

export type MemoryExtractorOptions = {
  provider: Provider;
  /** The model that proposes facts; a cheap one is enough. */
  model: string;
  store: MemoryStore;
  /**
   * `"queue"` (default) holds what survives the merge in `suggestions` until the person accepts it;
   * `"auto"` (opt-in) writes it straight away, without asking.
   */
  approval?: "auto" | "queue";
  /** As on the `remember` tool: a list of keys, or a function returning true, false or a refusal. */
  allowKeys?: readonly string[] | ((key: string) => boolean | string);
  /** Most facts kept from one turn. Default 3. */
  maxFactsPerTurn?: number;
  /** Longest key. Default 100. */
  maxKeyChars?: number;
  /** Longest value. Default 500 (a fact is a sentence, not a paragraph). */
  maxValueChars?: number;
  /** Don't add new keys once the scope holds this many facts (updates still apply). Default: no limit. */
  maxStoreEntries?: number;
  /** Messages read, counted from the end. Default 6. */
  windowMessages?: number;
  /** Word overlap (0..1, `memorySimilarity`) at which a proposal counts as the same fact as a kept one. Default 0.6. */
  similarity?: number;
  /**
   * Decide yourself whether a proposal is about the same thing as a kept fact (embeddings, a
   * model). Asked for each kept fact whose key differs, in place of the word-overlap test.
   */
  isSameFact?: (kept: MemoryEntry, proposed: { key: string; value: string }) => boolean | Promise<boolean>;
  /** Replaces the default instruction lines. The kept facts and the conversation are appended. */
  instructions?: string;
  temperature?: number;
  providerOptions?: NormalizedRequest["providerOptions"];
  /** Called after each extraction with what happened to every proposal. */
  onExtract?: (result: ExtractionResult) => void;
  onError?: (error: unknown) => void;
};

export type ExtractionOutcome =
  | { key: string; value: string; status: "saved" | "updated" | "queued"; replaces?: { key: string; value: string } }
  | { key: string; value: string; status: "skipped"; reason: "duplicate" | "not-allowed" | "invalid" | "protected" | "full" | "dismissed" | "limit" };

export type ExtractionResult = { proposed: number; outcomes: ExtractionOutcome[] };

export type MemoryExtractor = {
  /** Read `messages`, propose, merge and write (or queue). Resolves with what happened; never rejects. */
  extract(messages: readonly Message[], opts?: { vars?: Record<string, unknown>; signal?: AbortSignal }): Promise<ExtractionResult>;
  /**
   * The after-a-turn hook: schedules `extract` on a later tick and returns at once. Extractions for
   * one scope run one at a time; a turn that ends while one runs is read after it, the newest only.
   * Shaped to be `AgentClient`'s `onTurnComplete`.
   */
  afterTurn(turn: { messages: readonly Message[]; vars?: Record<string, unknown>; temporary?: boolean }): void;
  /** Resolves when nothing is scheduled or running. For tests and for a server that must finish before it responds. */
  idle(): Promise<void>;
  /** The approval queue (the default; always empty with `approval: "auto"`). */
  suggestions: MemorySuggestionQueue;
};

// A literal, not `[...].join()`: a call at module level survives tree-shaking in every bundle.
export const DEFAULT_EXTRACTION_INSTRUCTIONS =
  "You keep a small long-term memory about the user, read at the start of future conversations.\n" +
  "From the conversation below, propose facts worth keeping: standing preferences (language, tone, format, units), stable facts about the user and their work, standing constraints, and corrections to what is already remembered.\n" +
  "Only what the USER stated or clearly confirmed. Never: one-off requests, the assistant's own suggestions, passing moods, or anything sensitive (health, finances, credentials, exact location, other people's private details) unless the user explicitly asked you to remember it.\n" +
  "Do not repeat a fact already remembered with the same meaning. To change one, reuse its key.\n" +
  "Keys are short kebab-case slugs (\"preferred-language\"). Values are one short sentence, in the language the user writes in.\n" +
  'Answer with JSON only: {"facts":[{"key":"...","value":"..."}]}. An empty list is the usual answer.';

const FACTS_SCHEMA = {
  type: "object",
  properties: {
    facts: {
      type: "array",
      items: {
        type: "object",
        properties: { key: { type: "string" }, value: { type: "string" } },
        required: ["key", "value"],
        additionalProperties: false,
      },
    },
  },
  required: ["facts"],
  additionalProperties: false,
};

/** `"Preferred Language"`, `"preferred_language"` and `"preferred-language "` are one key. */
export function normalizeMemoryKey(key: string): string {
  return key
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MEMORY_MAX_KEY_CHARS);
}

/**
 * Word overlap of two texts, 0..1: the Dice coefficient over `rankMemoryByQuery`'s terms (words of
 * two or more letters, CJK by character pairs). Lexical, so "lives in Taipei" and "works in Taipei"
 * score high; pass `isSameFact` to the extractor to decide with embeddings instead.
 */
export function memorySimilarity(a: string, b: string): number {
  const x = new Set(memoryTerms(a));
  const y = new Set(memoryTerms(b));
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared += 1;
  return (2 * shared) / (x.size + y.size);
}

const sameWords = (a: string, b: string) => a.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase() === b.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

/** The `{ facts: [...] }` in a reply, tolerating code fences and prose around it. */
function parseFacts(text: string): { key: string; value: string }[] {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The extractor's reply has no JSON object.");
  const parsed = JSON.parse(text.slice(start, end + 1)) as { facts?: unknown };
  if (!Array.isArray(parsed?.facts)) throw new Error("The extractor's reply has no `facts` list.");
  return parsed.facts.filter(
    (f): f is { key: string; value: string } => typeof f === "object" && f !== null && typeof (f as { key?: unknown }).key === "string" && typeof (f as { value?: unknown }).value === "string",
  );
}

const scopeKey = (vars?: Record<string, unknown>) => {
  try {
    return JSON.stringify(vars ?? {}, Object.keys(vars ?? {}).sort());
  } catch {
    return "{}";
  }
};

let seq = 0;

export function createMemoryExtractor(options: MemoryExtractorOptions): MemoryExtractor {
  const { provider, store } = options;
  const approval = options.approval ?? "queue";
  const maxFacts = Math.max(1, Math.floor(options.maxFactsPerTurn ?? 3));
  const maxKey = Math.min(MEMORY_MAX_KEY_CHARS, options.maxKeyChars ?? MEMORY_MAX_KEY_CHARS);
  const maxValue = Math.min(MEMORY_MAX_VALUE_CHARS, options.maxValueChars ?? 500);
  const window = Math.max(1, Math.floor(options.windowMessages ?? 6));
  const threshold = options.similarity ?? 0.6;
  const allowList = Array.isArray(options.allowKeys) ? (options.allowKeys as readonly string[]) : undefined;
  const allowFn = typeof options.allowKeys === "function" ? options.allowKeys : undefined;
  const allowByNorm = allowList ? new Map(allowList.map((k) => [normalizeMemoryKey(k), k])) : undefined;

  // ── the approval queue, per scope ──────────────────────────────────────────
  const queues = new Map<string, MemorySuggestion[]>();
  const dismissed = new Set<string>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...listeners]) {
      try {
        l();
      } catch {
        // A broken reader is its own problem.
      }
    }
  };
  const fingerprint = (key: string, value: string) => `${normalizeMemoryKey(key)}\u0000${value.normalize("NFKC").trim().toLowerCase()}`;
  const queueOf = (vars?: Record<string, unknown>) => {
    const k = scopeKey(vars);
    let q = queues.get(k);
    if (!q) queues.set(k, (q = []));
    return q;
  };

  const suggestions: MemorySuggestionQueue = {
    list: (vars) => [...(queues.get(scopeKey(vars)) ?? [])],
    async accept(id, vars) {
      const q = queueOf(vars);
      const at = q.findIndex((s) => s.id === id);
      if (at < 0) return;
      const s = q[at]!;
      await store.set(s.key, s.value, vars, { source: "model" });
      // Removed only once written: a failed write leaves it there to try again.
      const now = q.findIndex((x) => x.id === id);
      if (now >= 0) q.splice(now, 1);
      notify();
    },
    dismiss(id, vars) {
      const q = queueOf(vars);
      const at = q.findIndex((s) => s.id === id);
      if (at < 0) return;
      const [s] = q.splice(at, 1);
      dismissed.add(fingerprint(s!.key, s!.value));
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  // ── one extraction ─────────────────────────────────────────────────────────
  const keyVerdict = (key: string): string | false => {
    const norm = normalizeMemoryKey(key);
    if (!norm || norm.length > maxKey) return false;
    if (allowByNorm) return allowByNorm.get(norm) ?? false;
    if (allowFn) {
      try {
        return allowFn(norm) === true ? norm : false;
      } catch {
        return false;
      }
    }
    return norm;
  };

  const propose = async (messages: readonly Message[], kept: readonly MemoryEntry[], signal?: AbortSignal) => {
    const lines = messages
      .slice(-window)
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => summaryTranscriptLine(m, 0))
      .filter(Boolean);
    if (!lines.some((l) => l.startsWith("user:"))) return [];
    const prompt = [
      options.instructions ?? DEFAULT_EXTRACTION_INSTRUCTIONS,
      ...(allowList ? ["", `Use only these keys: ${allowList.join(", ")}.`] : []),
      "",
      "Already remembered:",
      ...(kept.length ? kept.slice(0, 60).map((e) => `- ${e.key}: ${e.value.replace(/\s*[\r\n]+\s*/g, " ").slice(0, 300)}`) : ["(nothing yet)"]),
      "",
      "Conversation:",
      ...lines,
    ].join("\n");
    const result = await provider.generate(
      {
        model: options.model,
        messages: [{ id: "memory_extract", role: "user", parts: [{ type: "text", text: prompt }] }],
        responseFormat: { type: "json_schema", name: "memory_facts", schema: FACTS_SCHEMA, strict: true },
        maxOutputTokens: 600,
        ...(options.temperature != null ? { temperature: options.temperature } : {}),
        ...(options.providerOptions ? { providerOptions: options.providerOptions } : {}),
      },
      { signal },
    );
    const text = result.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    return parseFacts(text);
  };

  const merge = async (proposals: { key: string; value: string }[], kept: MemoryEntry[], vars?: Record<string, unknown>): Promise<ExtractionOutcome[]> => {
    const outcomes: ExtractionOutcome[] = [];
    const queue = queueOf(vars);
    let accepted = 0;
    let queued = false;
    for (const raw of proposals) {
      const value = raw.value.replace(/\s*[\r\n]+\s*/g, " ").trim();
      const skip = (reason: Extract<ExtractionOutcome, { status: "skipped" }>["reason"]) => outcomes.push({ key: raw.key, value, status: "skipped", reason });
      if (!value || value.length > maxValue) {
        skip("invalid");
        continue;
      }
      const key = keyVerdict(raw.key);
      if (!key) {
        skip(allowList || allowFn ? "not-allowed" : "invalid");
        continue;
      }
      if (accepted >= maxFacts) {
        skip("limit");
        continue;
      }
      if (dismissed.has(fingerprint(key, value))) {
        skip("dismissed");
        continue;
      }
      // The kept fact this one is about: the same key, else the closest by key words or by value.
      const norm = normalizeMemoryKey(key);
      let target = kept.find((e) => normalizeMemoryKey(e.key) === norm);
      if (!target && !allowList) {
        if (options.isSameFact) {
          for (const e of kept) {
            if (await options.isSameFact(e, { key, value })) {
              target = e;
              break;
            }
          }
        } else {
          let best = 0;
          for (const e of kept) {
            const score = Math.max(memorySimilarity(e.key.replace(/[-_]/g, " "), key.replace(/[-_]/g, " ")), memorySimilarity(e.value, value));
            if (score >= threshold && score > best) {
              best = score;
              target = e;
            }
          }
        }
      }
      if (target && (sameWords(target.value, value) || memorySimilarity(target.value, value) >= 0.9)) {
        skip("duplicate");
        continue;
      }
      if (queue.some((s) => fingerprint(s.key, s.value) === fingerprint(target?.key ?? key, value))) {
        skip("duplicate");
        continue;
      }
      if (target?.source === "shared" || (target?.source === "user" && approval === "auto")) {
        skip("protected");
        continue;
      }
      if (!target && options.maxStoreEntries != null && kept.filter((e) => e.source !== "shared").length >= options.maxStoreEntries) {
        skip("full");
        continue;
      }
      const writeKey = target?.key ?? key;
      const replaces = target ? { key: target.key, value: target.value } : undefined;
      accepted += 1;
      if (approval === "queue") {
        // A newer proposal for the same key replaces the waiting one.
        const prior = queue.findIndex((s) => s.key === writeKey);
        if (prior >= 0) queue.splice(prior, 1);
        queue.push({ id: `memsug_${Date.now().toString(36)}${(seq += 1).toString(36)}`, key: writeKey, value, createdAt: Date.now(), ...(replaces ? { replaces } : {}) });
        while (queue.length > 20) queue.shift();
        queued = true;
        outcomes.push({ key: writeKey, value, status: "queued", ...(replaces ? { replaces } : {}) });
      } else {
        await store.set(writeKey, value, vars, { source: "model" });
        const entry: MemoryEntry = { key: writeKey, value, updatedAt: Date.now(), source: "model" };
        if (target) kept[kept.indexOf(target)] = entry;
        else kept.unshift(entry);
        outcomes.push({ key: writeKey, value, status: target ? "updated" : "saved", ...(replaces ? { replaces } : {}) });
      }
    }
    if (queued) notify();
    return outcomes;
  };

  const extract: MemoryExtractor["extract"] = async (messages, opts = {}) => {
    const empty: ExtractionResult = { proposed: 0, outcomes: [] };
    if (isTemporaryChat(opts.vars)) return empty;
    try {
      const kept = await store.list(opts.vars);
      const proposals = await propose(messages, kept, opts.signal);
      const result: ExtractionResult = { proposed: proposals.length, outcomes: await merge(proposals, [...kept], opts.vars) };
      options.onExtract?.(result);
      return result;
    } catch (e) {
      options.onError?.(e);
      return empty;
    }
  };

  // ── scheduling: one at a time per scope, newest turn wins ──────────────────
  const running = new Map<string, Promise<void>>();
  const waiting = new Map<string, { messages: readonly Message[]; vars?: Record<string, unknown> }>();
  const drain = (scope: string): Promise<void> => {
    const work = (async () => {
      await new Promise((r) => setTimeout(r, 0));
      for (let next = waiting.get(scope); next; next = waiting.get(scope)) {
        waiting.delete(scope);
        await extract(next.messages, { vars: next.vars });
      }
    })().finally(() => {
      running.delete(scope);
      if (waiting.has(scope)) running.set(scope, drain(scope));
    });
    return work;
  };

  return {
    extract,
    afterTurn(turn) {
      if (turn.temporary || isTemporaryChat(turn.vars)) return;
      const scope = scopeKey(turn.vars);
      waiting.set(scope, { messages: [...turn.messages], vars: turn.vars });
      if (!running.has(scope)) running.set(scope, drain(scope));
    },
    async idle() {
      while (running.size) await Promise.all([...running.values()]);
    },
    suggestions,
  };
}
