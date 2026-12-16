// A summarizer that calls the provider the host already configured.
//
// `compactHistory` asks for a summary of the span it is about to drop every turn the history is over
// budget, and the span only grows at its end (the cut moves forward a turn or two at a time). Asking
// the model to re-read the whole span each time would cost a full transcript per turn, so this one is
// ROLLING: the summary of a span is cached against the ids of the messages it covers, and a longer
// span that starts with a cached one is summarized as "that summary, updated with these new
// messages". A branch that leaves the cached path simply finds a shorter cached prefix.
//
// Token-budgeted on both sides: no request carries more than `maxInputTokens` of transcript (a long
// first span is folded in chunks, each one rolling the summary forward), and the reply is capped at
// `maxSummaryTokens`. A failed or empty reply throws, and `compactHistory` falls back to trimming:
// a summarizer outage costs context, never the turn.
//
//   new ContextBuilder({ summarizer: createModelSummarizer(provider, { model: "gpt-4.1-mini" }) })

import { messageText, userMessage } from "../content/parts.js";
import type { Message } from "../content/types.js";
import type { NormalizedRequest, Provider } from "../providers/types.js";
import { estimateTokens, type TokenCounter } from "../tokens/estimate.js";
import type { Summarizer } from "./compaction.js";

export type ModelSummarizerOptions = {
  /** The (usually cheaper) model that writes the summary. */
  model: string;
  /** Most transcript tokens sent in one summarization request. A longer span is folded in chunks. Default 12000. */
  maxInputTokens?: number;
  /** Cap on the summary's length, sent as `maxOutputTokens`. Default 800. */
  maxSummaryTokens?: number;
  /** Replaces the default instruction lines (what to keep, what to drop). The transcript is appended after them. */
  instructions?: string;
  /** Longest tool output quoted in the transcript, in characters. `0` leaves tool outputs out. Default 300. */
  toolOutputChars?: number;
  /** Summaries kept for reuse (one per covered span). Default 16. */
  cacheSize?: number;
  counter?: TokenCounter;
  temperature?: number;
  reasoning?: NormalizedRequest["reasoning"];
  providerOptions?: NormalizedRequest["providerOptions"];
  /** Called after each summary is produced or reused, for a trace pane or metering. */
  onSummary?: (info: SummaryInfo) => void;
};

export type SummaryInfo = {
  summary: string;
  /** Messages the summary covers. */
  covered: number;
  /** Of those, how many were already covered by a cached summary (no model call spent on them). */
  reused: number;
  /** Model calls this summary cost: 0 when it came straight from the cache. */
  calls: number;
};

export type ModelSummarizer = Summarizer & {
  /** Forget every cached summary, e.g. when a thread is deleted. */
  clear(): void;
};

// A literal, not `[...].join()`: a call at module level survives tree-shaking in every bundle.
export const DEFAULT_SUMMARY_INSTRUCTIONS =
  "Compress this conversation span into a brief the assistant can act on.\n" +
  "Keep: decisions made, facts established, user preferences, unresolved threads, and identifiers (ids, addresses, filenames).\n" +
  "Drop: pleasantries, restatements, and anything superseded by a later turn.\n" +
  "Write it as terse notes, not prose, in the language the conversation uses. No preamble.";

const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, " ").trim();

function clipChars(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
}

/** One line per message: who said it, what it said, the tools it called and (clipped) what they returned. */
export function summaryTranscriptLine(m: Message, toolOutputChars = 300): string {
  const bits: string[] = [];
  const said = oneLine(messageText(m));
  if (said) bits.push(said);
  for (const p of m.parts) {
    if (p.type === "tool-call") bits.push(`→ called ${p.name}`);
    else if (p.type === "tool-result" && toolOutputChars > 0) {
      let out: string;
      try {
        out = typeof p.output === "string" ? p.output : JSON.stringify(p.output);
      } catch {
        out = "[unserializable]";
      }
      if (out) bits.push(`← ${p.name}: ${clipChars(oneLine(out), toolOutputChars)}`);
    }
  }
  return bits.length ? `${m.role}: ${bits.join(" ")}` : "";
}

/**
 * The prompt for one rolling step: the summary so far (if any) and the transcript that follows it.
 * Exposed so a host can reuse the framing with its own model call.
 */
export function buildRollingSummaryPrompt(previous: string | undefined, lines: readonly string[], instructions = DEFAULT_SUMMARY_INSTRUCTIONS): string {
  return [
    instructions,
    ...(previous
      ? ["", "The summary so far:", previous, "", "Update it with the conversation that follows. Return the whole updated summary, not only what changed."]
      : []),
    "",
    lines.join("\n"),
  ].join("\n");
}

type CacheEntry = { ids: readonly string[]; summary: string };

const startsWith = (ids: readonly string[], prefix: readonly string[]) => {
  if (prefix.length > ids.length) return false;
  for (let i = 0; i < prefix.length; i += 1) if (ids[i] !== prefix[i]) return false;
  return true;
};

/**
 * A `Summarizer` backed by `provider.generate`. Rolling and cached by the span it covers: a turn
 * whose dropped span is the one already summarized costs nothing, and one that drops two more
 * messages sends only those two plus the summary so far.
 */
export function createModelSummarizer(provider: Provider, options: ModelSummarizerOptions): ModelSummarizer {
  const counter = options.counter ?? estimateTokens;
  const maxInput = Math.max(200, Math.floor(options.maxInputTokens ?? 12_000));
  const maxSummary = Math.max(32, Math.floor(options.maxSummaryTokens ?? 800));
  const toolChars = Math.max(0, Math.floor(options.toolOutputChars ?? 300));
  const cacheSize = Math.max(1, Math.floor(options.cacheSize ?? 16));
  const instructions = options.instructions ?? DEFAULT_SUMMARY_INSTRUCTIONS;
  // Most recently used last.
  const cache: CacheEntry[] = [];
  const inflight = new Map<string, Promise<string>>();

  const remember = (ids: readonly string[], summary: string) => {
    const at = cache.findIndex((e) => e.ids.length === ids.length && startsWith(ids, e.ids));
    if (at >= 0) cache.splice(at, 1);
    cache.push({ ids, summary });
    while (cache.length > cacheSize) cache.shift();
  };
  const longestPrefix = (ids: readonly string[]): CacheEntry | undefined => {
    let best: CacheEntry | undefined;
    for (const e of cache) if (startsWith(ids, e.ids) && (!best || e.ids.length > best.ids.length)) best = e;
    if (best) {
      cache.splice(cache.indexOf(best), 1);
      cache.push(best);
    }
    return best;
  };

  const ask = async (previous: string | undefined, lines: readonly string[], signal?: AbortSignal): Promise<string> => {
    const prompt = buildRollingSummaryPrompt(previous, lines, instructions);
    const result = await provider.generate(
      {
        model: options.model,
        messages: [userMessage(prompt, "summary_request")],
        maxOutputTokens: maxSummary,
        ...(options.temperature != null ? { temperature: options.temperature } : {}),
        ...(options.reasoning ? { reasoning: options.reasoning } : {}),
        ...(options.providerOptions ? { providerOptions: options.providerOptions } : {}),
      },
      { signal },
    );
    const text = result.parts
      .filter((p): p is Extract<typeof p, { type: "text" }> => p.type === "text")
      .map((p) => p.text)
      .join("")
      .trim();
    if (!text) throw new Error("The summarizer returned no text.");
    return text;
  };

  /** Lines that fit one request, each clipped so even a single huge message fits. */
  const fitLine = (line: string, budget: number): string => {
    let out = line;
    for (let tokens = counter(out); tokens > budget && out.length > 1; tokens = counter(out)) {
      out = `${out.slice(0, Math.max(1, Math.floor((out.length * budget) / tokens) - 1))}…`;
    }
    return out;
  };

  const summarize = async (messages: readonly Message[], signal?: AbortSignal): Promise<string> => {
    const ids = messages.map((m) => m.id);
    const hit = longestPrefix(ids);
    if (hit && hit.ids.length === ids.length) {
      options.onSummary?.({ summary: hit.summary, covered: ids.length, reused: ids.length, calls: 0 });
      return hit.summary;
    }
    let previous = hit?.summary;
    const start = hit?.ids.length ?? 0;
    let calls = 0;
    // Room for the transcript once the instructions and the summary so far are in the request.
    const overhead = () => counter(instructions) + (previous ? counter(previous) + 40 : 0);
    let chunk: string[] = [];
    let used = 0;
    let chunkEnd = start;
    const flush = async () => {
      if (!chunk.length) return;
      previous = await ask(previous, chunk, signal);
      calls += 1;
      remember(ids.slice(0, chunkEnd), previous);
      chunk = [];
      used = 0;
    };
    for (let i = start; i < messages.length; i += 1) {
      const raw = summaryTranscriptLine(messages[i]!, toolChars);
      if (raw) {
        const budget = Math.max(50, maxInput - overhead());
        const line = fitLine(raw, budget);
        const size = counter(line) + 1;
        if (chunk.length && used + size > budget) await flush();
        chunk.push(line);
        used += size;
      }
      chunkEnd = i + 1;
    }
    await flush();
    if (previous === undefined) throw new Error("Nothing to summarize.");
    // Messages with nothing to say after the last flush are still covered by it.
    remember(ids, previous);
    options.onSummary?.({ summary: previous, covered: ids.length, reused: start, calls });
    return previous;
  };

  const summarizer = ((messages: readonly Message[], signal?: AbortSignal) => {
    const key = messages.map((m) => m.id).join("\u0000");
    const running = inflight.get(key);
    if (running) return running;
    const work = summarize(messages, signal).finally(() => inflight.delete(key));
    inflight.set(key, work);
    return work;
  }) as ModelSummarizer;
  summarizer.clear = () => {
    cache.length = 0;
  };
  return summarizer;
}
