import { describe, expect, it, vi } from "vitest";
import type { Message } from "../content/types.js";
import type { GenerateResult, NormalizedRequest, Provider } from "../providers/types.js";
import { ContextBuilder } from "./builder.js";
import { compactHistory } from "./compaction.js";
import { buildRollingSummaryPrompt, createModelSummarizer, summaryTranscriptLine } from "./summarizer.js";

const msg = (role: "user" | "assistant", text: string, id: string): Message => ({ id, role, parts: [{ type: "text", text }] });

/** A conversation of `n` messages, ids m0..m{n-1}. */
const convo = (n: number, words = 5): Message[] =>
  Array.from({ length: n }, (_, i) => msg(i % 2 ? "assistant" : "user", `turn ${i} ${"word ".repeat(words)}`.trim(), `m${i}`));

/** A provider whose `generate` records each request and answers with a summary naming the call number. */
function mockProvider(reply?: (req: NormalizedRequest, n: number) => string) {
  const requests: NormalizedRequest[] = [];
  const generate = vi.fn(async (req: NormalizedRequest, _opts?: unknown): Promise<GenerateResult> => {
    requests.push(req);
    const text = reply ? reply(req, requests.length) : `summary #${requests.length}`;
    return { parts: [{ type: "text", text }], finishReason: "stop", usage: {}, modelId: req.model };
  });
  const provider = {
    id: "mock",
    label: "Mock",
    capabilities: {} as Provider["capabilities"],
    transport: { kind: "custom", credentialSafe: true, fetch: async () => new Response(null) },
    generate,
    stream: async function* () {},
  } as unknown as Provider;
  return { provider, requests, generate };
}

const promptOf = (req: NormalizedRequest) => (req.messages[0]!.parts[0] as { text: string }).text;

describe("createModelSummarizer", () => {
  it("summarizes a span with the configured model and a capped reply", async () => {
    const { provider, requests } = mockProvider();
    const summarize = createModelSummarizer(provider, { model: "cheap", maxSummaryTokens: 300 });
    const out = await summarize(convo(4));
    expect(out).toBe("summary #1");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.model).toBe("cheap");
    expect(requests[0]!.maxOutputTokens).toBe(300);
    expect(promptOf(requests[0]!)).toContain("user: turn 0");
    expect(promptOf(requests[0]!)).not.toContain("The summary so far");
  });

  it("returns the cached summary for the same span without a model call", async () => {
    const { provider, generate } = mockProvider();
    const onSummary = vi.fn();
    const summarize = createModelSummarizer(provider, { model: "cheap", onSummary });
    await summarize(convo(4));
    expect(await summarize(convo(4))).toBe("summary #1");
    expect(generate).toHaveBeenCalledTimes(1);
    expect(onSummary).toHaveBeenLastCalledWith({ summary: "summary #1", covered: 4, reused: 4, calls: 0 });
  });

  it("rolls forward: a longer span sends only the new messages plus the summary so far", async () => {
    const { provider, requests } = mockProvider();
    const onSummary = vi.fn();
    const summarize = createModelSummarizer(provider, { model: "cheap", onSummary });
    await summarize(convo(4));
    const out = await summarize(convo(6));
    expect(out).toBe("summary #2");
    const second = promptOf(requests[1]!);
    expect(second).toContain("The summary so far:\nsummary #1");
    expect(second).toContain("turn 4");
    expect(second).toContain("turn 5");
    expect(second).not.toContain("turn 3");
    expect(onSummary).toHaveBeenLastCalledWith({ summary: "summary #2", covered: 6, reused: 4, calls: 1 });
  });

  it("starts over from the longest shared prefix when the span is on another branch", async () => {
    const { provider, requests } = mockProvider();
    const summarize = createModelSummarizer(provider, { model: "cheap" });
    await summarize(convo(4));
    const branch = [...convo(2), msg("user", "a different turn", "b2"), msg("assistant", "another", "b3")];
    await summarize(branch);
    expect(promptOf(requests[1]!)).not.toContain("The summary so far");
    expect(promptOf(requests[1]!)).toContain("a different turn");
  });

  it("folds a span longer than maxInputTokens in chunks, each rolling the summary", async () => {
    const { provider, requests } = mockProvider();
    const summarize = createModelSummarizer(provider, { model: "cheap", maxInputTokens: 300 });
    const out = await summarize(convo(20, 40));
    expect(requests.length).toBeGreaterThan(1);
    expect(out).toBe(`summary #${requests.length}`);
    for (const [i, req] of requests.entries()) {
      if (i > 0) expect(promptOf(req)).toContain(`The summary so far:\nsummary #${i}`);
    }
    // Every message made it into some request, each one once.
    const all = requests.map(promptOf).join("\n");
    for (let i = 0; i < 20; i += 1) expect(all.match(new RegExp(`turn ${i} `, "g"))).toHaveLength(1);
  });

  it("clips a single message larger than the budget instead of overflowing", async () => {
    const { provider, requests } = mockProvider();
    const summarize = createModelSummarizer(provider, { model: "cheap", maxInputTokens: 200 });
    await summarize([msg("user", "x ".repeat(5000), "big"), msg("assistant", "ok", "a")]);
    for (const req of requests) expect(promptOf(req).length).toBeLessThan(2000);
  });

  it("throws on an empty reply, so compaction falls back to trimming", async () => {
    const { provider } = mockProvider(() => "   ");
    const summarize = createModelSummarizer(provider, { model: "cheap" });
    await expect(summarize(convo(4))).rejects.toThrow();
    const result = await compactHistory(convo(40, 30), { limitTokens: 400, summarizer: summarize, keepRecent: 4 });
    expect(result.strategy).toBe("trim");
  });

  it("shares one request between concurrent calls for the same span", async () => {
    const { provider, generate } = mockProvider();
    const summarize = createModelSummarizer(provider, { model: "cheap" });
    const [a, b] = await Promise.all([summarize(convo(4)), summarize(convo(4))]);
    expect(a).toBe(b);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("passes the abort signal to the provider", async () => {
    const { provider, generate } = mockProvider();
    const summarize = createModelSummarizer(provider, { model: "cheap" });
    const controller = new AbortController();
    await summarize(convo(4), controller.signal);
    expect(generate.mock.calls[0]![1]).toEqual({ signal: controller.signal });
  });

  it("clear() forgets cached summaries", async () => {
    const { provider, generate } = mockProvider();
    const summarize = createModelSummarizer(provider, { model: "cheap" });
    await summarize(convo(4));
    summarize.clear();
    await summarize(convo(4));
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("is one line of ContextBuilder config, and over-budget turns reuse the rolling summary", async () => {
    const { provider, requests } = mockProvider();
    const builder = new ContextBuilder({
      contextWindow: 4_000,
      maxOutputTokens: 500,
      keepRecent: 4,
      summarizer: createModelSummarizer(provider, { model: "cheap" }),
    });
    const history = convo(60, 60);
    const first = await builder.build({ messages: history });
    expect(first.messages[0]!.metadata).toMatchObject({ superchat: "compaction-summary" });
    expect(first.trace.entries.find((e) => e.id === "history")?.status).toBe("compacted");
    const calls = requests.length;
    // The same history again: no new request.
    await builder.build({ messages: history });
    expect(requests.length).toBe(calls);
    // Two more turns: one small request carrying the summary so far.
    await builder.build({ messages: [...history, msg("user", "next", "n1"), msg("assistant", "reply", "n2")] });
    expect(requests.length).toBe(calls + 1);
    expect(promptOf(requests.at(-1)!)).toContain("The summary so far:");
  });
});

describe("summary transcript", () => {
  it("writes tool calls and clipped tool outputs on the message's line", () => {
    const m: Message = {
      id: "t",
      role: "assistant",
      parts: [
        { type: "text", text: "Looking\nit up" },
        { type: "tool-call", callId: "c", name: "search", input: {}, status: "done" },
        { type: "tool-result", callId: "c", name: "search", output: { id: "ord_42", note: "y".repeat(500) } },
      ],
    };
    const line = summaryTranscriptLine(m, 40);
    expect(line).toMatch(/^assistant: Looking it up → called search ← search: \{"id":"ord_42"/);
    expect(line.length).toBeLessThan(120);
    expect(summaryTranscriptLine(m, 0)).not.toContain("←");
  });

  it("frames an update when there is a summary so far", () => {
    expect(buildRollingSummaryPrompt("old notes", ["user: hi"])).toContain("The summary so far:\nold notes");
    expect(buildRollingSummaryPrompt(undefined, ["user: hi"])).not.toContain("so far");
  });
});
