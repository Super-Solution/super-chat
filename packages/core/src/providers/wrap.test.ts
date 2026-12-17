import { describe, expect, it, vi } from "vitest";
import { createOpenAICompatibleProfile, createProviderFromProfile, normalizeProviderProfile } from "./profile.js";
import { mapProviderRequest, withMessageLimit, withToolResultStubs } from "./wrap.js";
import type { Message } from "../content/types.js";
import type { GenerateResult, NormalizedRequest, Provider, StreamEvent } from "./types.js";
import type { Transport } from "../transport/types.js";

function fake() {
  const seen: NormalizedRequest[] = [];
  const result: GenerateResult = { parts: [], finishReason: "stop", usage: {}, modelId: "m" };
  const provider: Provider = {
    id: "fake",
    label: "Fake",
    capabilities: { streaming: true, backgroundJobs: true } as Provider["capabilities"],
    transport: {} as Transport,
    async generate(req) {
      seen.push(req);
      return result;
    },
    async *stream(req): AsyncIterable<StreamEvent> {
      seen.push(req);
      yield { type: "finish", finishReason: "stop" };
    },
    async startJob(req) {
      seen.push(req);
      return { provider: "fake", id: "j", model: "m", createdAt: 0 };
    },
  };
  return { provider, seen };
}

const ask = (id: string): Message => ({ id, role: "user", parts: [{ type: "text", text: id }] });
const step = (i: number, output: unknown = { ok: true }): Message[] => [
  { id: `a${i}`, role: "assistant", parts: [{ type: "tool-call", callId: `c${i}`, name: "read", input: {}, status: "done" } as never] },
  { id: `t${i}`, role: "tool", parts: [{ type: "tool-result", callId: `c${i}`, name: "read", output }] },
];

describe("mapProviderRequest", () => {
  it("changes the request of generate, stream and startJob, and nothing else", async () => {
    const { provider, seen } = fake();
    const wrapped = mapProviderRequest(provider, (r) => ({ ...r, model: "changed" }));
    expect(wrapped.id).toBe("fake");
    expect(wrapped.capabilities).toBe(provider.capabilities);
    await wrapped.generate({ model: "m", messages: [] });
    for await (const _ of wrapped.stream({ model: "m", messages: [] })) void _;
    await wrapped.startJob!({ model: "m", messages: [] });
    expect(seen.map((r) => r.model)).toEqual(["changed", "changed", "changed"]);
  });

  it("leaves out a method the provider does not have", () => {
    const { provider } = fake();
    delete (provider as { startJob?: unknown }).startJob;
    expect(mapProviderRequest(provider, (r) => r).startJob).toBeUndefined();
  });
});

describe("withMessageLimit", () => {
  const history = [ask("q"), ...[0, 1, 2, 3, 4, 5].flatMap((i) => step(i))]; // 1 + 6 * 2 = 13 wire messages

  it("sends the request as it is when it fits", async () => {
    const { provider, seen } = fake();
    const request = { model: "m", messages: history };
    await withMessageLimit(provider, { maxMessages: 13 }).generate(request);
    expect(seen[0]).toBe(request);
  });

  it("keeps the request, system message included, under the limit and keeps the question", async () => {
    const { provider, seen } = fake();
    const wrapped = withMessageLimit(provider, { maxMessages: 10 });
    await wrapped.generate({ model: "m", system: "be brief", messages: history });
    const sent = seen[0]!.messages;
    // 10 - 1 (system) = 9: the question and the last four steps.
    expect(sent.map((m) => m.id)).toEqual(["q", "a2", "t2", "a3", "t3", "a4", "t4", "a5", "t5"]);
    expect(seen[0]!.system).toBe("be brief");
  });

  it("can leave the question to the cut", async () => {
    const { provider, seen } = fake();
    await withMessageLimit(provider, { maxMessages: 9, pinQuestion: false }).generate({ model: "m", messages: history });
    expect(seen[0]!.messages.map((m) => m.id)).toEqual(["a2", "t2", "a3", "t3", "a4", "t4", "a5", "t5"]);
  });

  it("takes a margin and a count", async () => {
    const { provider, seen } = fake();
    await withMessageLimit(provider, { maxMessages: 10, margin: 4, count: () => 1, pinQuestion: false }).generate({ model: "m", messages: history });
    expect(seen[0]!.messages).toHaveLength(6); // room 6, one each: a3 t3 a4 t4 a5 t5
  });

  it("refuses a limit that is not a whole number of at least 1", () => {
    const { provider } = fake();
    for (const maxMessages of [0, -3, 1.5, Number.NaN]) expect(() => withMessageLimit(provider, { maxMessages })).toThrow(RangeError);
  });
});

describe("withToolResultStubs", () => {
  it("stubs old big results in what is sent, not in what the caller holds", async () => {
    const { provider, seen } = fake();
    const big = { text: "x".repeat(5_000) };
    const messages = [ask("q"), ...[0, 1, 2, 3, 4].flatMap((i) => step(i, big))];
    await withToolResultStubs(provider, {}).generate({ model: "m", messages });
    const sent = seen[0]!.messages.filter((m) => m.role === "tool").map((m) => (m.parts[0] as { output: { stub?: boolean } }).output.stub === true);
    expect(sent).toEqual([true, true, false, false, false]);
    expect((messages[2]!.parts[0] as { output: unknown }).output).toBe(big);
  });
});

describe("a profile's maxMessages", () => {
  it("is checked, and applied to the provider built from it", async () => {
    expect(() => normalizeProviderProfile({ id: "x", label: "X", protocol: "openai-chat", baseUrl: "https://r.example/v1", maxMessages: 0 })).toThrow(/maxMessages/);
    const fetch = vi.fn(async () => new Response(JSON.stringify({ id: "r", model: "m", choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }), { status: 200 }));
    const transport: Transport = { kind: "custom", credentialSafe: true, fetch };
    const profile = createOpenAICompatibleProfile({ id: "router", label: "Router", baseUrl: "https://r.example/v1", maxMessages: 6 });
    const provider = createProviderFromProfile(profile, transport);
    await provider.generate({ model: "m", messages: [ask("q"), ...[0, 1, 2, 3].flatMap((i) => step(i))] });
    const body = (fetch.mock.calls[0] as unknown as [{ body: { messages: unknown[] } }])[0].body;
    expect(body.messages.length).toBeLessThanOrEqual(6);
    expect(JSON.stringify(body.messages)).toContain('"q"');
  });

  it("changes nothing without it", async () => {
    const transport: Transport = { kind: "custom", credentialSafe: true, fetch: vi.fn(async () => new Response("{}")) };
    const profile = createOpenAICompatibleProfile({ id: "router", label: "Router", baseUrl: "https://r.example/v1" });
    const provider = createProviderFromProfile(profile, transport);
    expect(Object.getPrototypeOf(provider)).toBe(Object.prototype);
  });
});
