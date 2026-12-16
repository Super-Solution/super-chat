import { describe, expect, it, vi } from "vitest";
import type { Message } from "../content/types.js";
import type { GenerateResult, NormalizedRequest, Provider } from "../providers/types.js";
import { createMemoryExtractor, memorySimilarity, normalizeMemoryKey } from "./extractor.js";
import { createMemoryMemoryStore, TEMPORARY_CHAT_VAR } from "./memory.js";

const msg = (role: "user" | "assistant", text: string, id = `${role}_${Math.random()}`): Message => ({ id, role, parts: [{ type: "text", text }] });
const turn = (user: string, assistant = "OK.") => [msg("user", user), msg("assistant", assistant)];

/** A provider whose reply is the facts given (or raw text), recording each request. */
function mockProvider(reply: { key: string; value: string }[] | string | ((req: NormalizedRequest) => string)) {
  const requests: NormalizedRequest[] = [];
  const generate = vi.fn(async (req: NormalizedRequest, _opts?: unknown): Promise<GenerateResult> => {
    requests.push(req);
    const text = typeof reply === "function" ? reply(req) : typeof reply === "string" ? reply : JSON.stringify({ facts: reply });
    return { parts: [{ type: "text", text }], finishReason: "stop", usage: {}, modelId: req.model };
  });
  const provider = { id: "mock", label: "Mock", capabilities: {}, transport: {}, generate, stream: async function* () {} } as unknown as Provider;
  return { provider, requests, generate };
}
const promptOf = (req: NormalizedRequest) => (req.messages[0]!.parts[0] as { text: string }).text;

describe("normalizeMemoryKey / memorySimilarity", () => {
  it("folds case, separators and width into one slug", () => {
    expect(normalizeMemoryKey("Preferred Language")).toBe("preferred-language");
    expect(normalizeMemoryKey("preferred_language ")).toBe("preferred-language");
    expect(normalizeMemoryKey("ＰＲＥＦＥＲＲＥＤ－ＬＡＮＧＵＡＧＥ")).toBe("preferred-language");
    expect(normalizeMemoryKey("偏好 語言")).toBe("偏好-語言");
  });

  it("scores word overlap, CJK by character pairs", () => {
    expect(memorySimilarity("Prefers short answers", "prefers short answers please")).toBeGreaterThan(0.7);
    expect(memorySimilarity("Lives in Taipei", "Prefers dark mode")).toBe(0);
    expect(memorySimilarity("喜歡簡短的回答", "喜歡簡短回答")).toBeGreaterThan(0.5);
  });
});

describe("createMemoryExtractor", () => {
  it("saves a proposed fact as source model, with structured output and the kept facts in the prompt", async () => {
    const store = createMemoryMemoryStore();
    await store.set("name", "Ann", undefined, { source: "user" });
    const { provider, requests } = mockProvider([{ key: "Preferred Language", value: "Prefers replies in Traditional Chinese." }]);
    const extractor = createMemoryExtractor({ approval: "auto", provider, model: "cheap", store });
    const result = await extractor.extract(turn("Please always answer me in Traditional Chinese."));
    expect(result.outcomes).toEqual([{ key: "preferred-language", value: "Prefers replies in Traditional Chinese.", status: "saved" }]);
    expect((await store.list())[0]).toMatchObject({ key: "preferred-language", source: "model" });
    expect(requests[0]!.model).toBe("cheap");
    expect(requests[0]!.responseFormat).toMatchObject({ type: "json_schema", name: "memory_facts" });
    expect(promptOf(requests[0]!)).toContain("- name: Ann");
    expect(promptOf(requests[0]!)).toContain("user: Please always answer me in Traditional Chinese.");
  });

  it("drops a fact already kept with the same meaning", async () => {
    const store = createMemoryMemoryStore();
    await store.set("preferred-language", "Prefers replies in Traditional Chinese.");
    const { provider } = mockProvider([{ key: "preferred_language", value: "prefers replies in traditional chinese" }]);
    const result = await createMemoryExtractor({ approval: "auto", provider, model: "m", store }).extract(turn("Chinese please"));
    expect(result.outcomes[0]).toMatchObject({ status: "skipped", reason: "duplicate" });
    expect(await store.list()).toHaveLength(1);
  });

  it("merges a fact about the same thing into the kept key instead of adding a second", async () => {
    const store = createMemoryMemoryStore();
    await store.set("answer-length", "Prefers short answers.");
    // A different key, but the value says nearly the same thing about the same topic.
    const { provider } = mockProvider([{ key: "response-style", value: "Prefers short answers with bullet points." }]);
    const result = await createMemoryExtractor({ approval: "auto", provider, model: "m", store }).extract(turn("Short answers, bullet points."));
    expect(result.outcomes[0]).toMatchObject({ key: "answer-length", status: "updated", replaces: { key: "answer-length", value: "Prefers short answers." } });
    expect(await store.list()).toEqual([expect.objectContaining({ key: "answer-length", value: "Prefers short answers with bullet points.", source: "model" })]);
  });

  it("matches a kept key by its normalized form", async () => {
    const store = createMemoryMemoryStore();
    await store.set("Home_City", "Lives in Taipei.");
    const { provider } = mockProvider([{ key: "home-city", value: "Moved to Kaohsiung." }]);
    const result = await createMemoryExtractor({ approval: "auto", provider, model: "m", store }).extract(turn("I moved to Kaohsiung."));
    expect(result.outcomes[0]).toMatchObject({ key: "Home_City", status: "updated" });
  });

  it("dedupes within one reply and caps facts per turn", async () => {
    const store = createMemoryMemoryStore();
    const { provider } = mockProvider([
      { key: "a", value: "Likes tea." },
      { key: "A", value: "likes tea" },
      { key: "b", value: "Works at Acme." },
      { key: "c", value: "Has a dog named Mochi." },
    ]);
    const result = await createMemoryExtractor({ approval: "auto", provider, model: "m", store, maxFactsPerTurn: 2 }).extract(turn("..."));
    expect(result.outcomes.map((o) => o.status)).toEqual(["saved", "skipped", "saved", "skipped"]);
    expect(result.outcomes[1]).toMatchObject({ reason: "duplicate" });
    expect(result.outcomes[3]).toMatchObject({ reason: "limit" });
  });

  it("respects allowKeys (list and function), value limits and the store limit", async () => {
    const store = createMemoryMemoryStore();
    const { provider, requests } = mockProvider([
      { key: "Preferred Language", value: "zh-TW" },
      { key: "salary", value: "Earns a lot." },
      { key: "tone", value: "x".repeat(600) },
    ]);
    const listed = await createMemoryExtractor({ approval: "auto", provider, model: "m", store, allowKeys: ["preferred-language", "tone"] }).extract(turn("..."));
    expect(listed.outcomes.map((o) => (o.status === "skipped" ? o.reason : o.status))).toEqual(["saved", "not-allowed", "invalid"]);
    expect(promptOf(requests[0]!)).toContain("Use only these keys: preferred-language, tone");

    const fnStore = createMemoryMemoryStore();
    const fn = await createMemoryExtractor({ approval: "auto", provider, model: "m", store: fnStore, allowKeys: (k) => k !== "salary" }).extract(turn("..."));
    expect(fn.outcomes.map((o) => o.status)).toEqual(["saved", "skipped", "skipped"]);

    const full = createMemoryMemoryStore();
    await full.set("x", "1");
    const capped = await createMemoryExtractor({ approval: "auto", provider: mockProvider([{ key: "new", value: "A new fact." }]).provider, model: "m", store: full, maxStoreEntries: 1 }).extract(turn("..."));
    expect(capped.outcomes[0]).toMatchObject({ reason: "full" });
  });

  it("never overwrites a fact the person wrote, nor a shared one", async () => {
    const store = createMemoryMemoryStore();
    await store.set("answer-length", "Prefers short answers.", undefined, { source: "user" });
    const { provider } = mockProvider([{ key: "answer-length", value: "Prefers long answers." }]);
    const result = await createMemoryExtractor({ approval: "auto", provider, model: "m", store }).extract(turn("Give me a long one this time."));
    expect(result.outcomes[0]).toMatchObject({ reason: "protected" });
    expect((await store.list())[0]!.value).toBe("Prefers short answers.");
  });

  it("reads nothing in a temporary chat", async () => {
    const store = createMemoryMemoryStore();
    const { provider, generate } = mockProvider([{ key: "a", value: "b" }]);
    const extractor = createMemoryExtractor({ approval: "auto", provider, model: "m", store });
    expect(await extractor.extract(turn("remember a"), { vars: { [TEMPORARY_CHAT_VAR]: true } })).toEqual({ proposed: 0, outcomes: [] });
    extractor.afterTurn({ messages: turn("remember a"), temporary: true });
    await extractor.idle();
    expect(generate).not.toHaveBeenCalled();
    expect(await store.list()).toEqual([]);
  });

  it("makes no request when there is nothing the user said", async () => {
    const { provider, generate } = mockProvider([]);
    await createMemoryExtractor({ approval: "auto", provider, model: "m", store: createMemoryMemoryStore() }).extract([msg("assistant", "Hello!")]);
    expect(generate).not.toHaveBeenCalled();
  });

  it("reads only the last windowMessages", async () => {
    const { provider, requests } = mockProvider([]);
    const messages = [...turn("old fact one"), ...turn("old fact two"), ...turn("new fact")];
    await createMemoryExtractor({ approval: "auto", provider, model: "m", store: createMemoryMemoryStore(), windowMessages: 2 }).extract(messages);
    expect(promptOf(requests[0]!)).toContain("new fact");
    expect(promptOf(requests[0]!)).not.toContain("old fact");
  });

  it("tolerates prose and code fences around the JSON, and never rejects", async () => {
    const fenced = mockProvider('Here you go:\n```json\n{"facts":[{"key":"k","value":"A fact."}]}\n```');
    expect((await createMemoryExtractor({ approval: "auto", provider: fenced.provider, model: "m", store: createMemoryMemoryStore() }).extract(turn("x"))).outcomes).toHaveLength(1);
    const onError = vi.fn();
    const broken = mockProvider("no json here");
    const result = await createMemoryExtractor({ approval: "auto", provider: broken.provider, model: "m", store: createMemoryMemoryStore(), onError }).extract(turn("x"));
    expect(result).toEqual({ proposed: 0, outcomes: [] });
    expect(onError).toHaveBeenCalled();
    const failing = { ...broken.provider, generate: async () => Promise.reject(new Error("503")) } as Provider;
    await expect(createMemoryExtractor({ approval: "auto", provider: failing, model: "m", store: createMemoryMemoryStore() }).extract(turn("x"))).resolves.toEqual({ proposed: 0, outcomes: [] });
  });

  it("afterTurn returns at once, runs later, one at a time per scope, newest turn wins", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: string[] = [];
    const { provider } = mockProvider((req) => {
      seen.push(promptOf(req).split("\n").at(-2)!);
      return JSON.stringify({ facts: [] });
    });
    const slow = { ...provider, generate: async (req: NormalizedRequest) => (await gate, provider.generate(req)) } as Provider;
    const extractor = createMemoryExtractor({ approval: "auto", provider: slow, model: "m", store: createMemoryMemoryStore() });
    extractor.afterTurn({ messages: turn("first"), vars: { userId: "a" } });
    expect(seen).toEqual([]);
    await new Promise((r) => setTimeout(r, 5));
    extractor.afterTurn({ messages: turn("second"), vars: { userId: "a" } });
    extractor.afterTurn({ messages: turn("third"), vars: { userId: "a" } });
    release();
    await extractor.idle();
    expect(seen).toEqual(["user: first", "user: third"]);
  });

  describe("approval queue", () => {
    it("queues instead of writing; accept writes it, dismiss keeps it from coming back", async () => {
      const store = createMemoryMemoryStore();
      await store.set("answer-length", "Prefers short answers.", undefined, { source: "user" });
      const { provider } = mockProvider([
        { key: "pet", value: "Has a cat named Mochi." },
        { key: "answer-length", value: "Prefers detailed answers." },
      ]);
      const extractor = createMemoryExtractor({ provider, model: "m", store, approval: "queue" });
      const listener = vi.fn();
      extractor.suggestions.subscribe(listener);
      const vars = { userId: "u1" };
      const result = await extractor.extract(turn("..."), { vars });
      expect(result.outcomes.map((o) => o.status)).toEqual(["queued", "queued"]);
      expect(listener).toHaveBeenCalledTimes(1);
      expect((await store.list()).map((e) => e.key)).toEqual(["answer-length"]);
      // A person's own fact may be replaced, but only by the person: it is offered, with what it replaces.
      const [pet, length] = extractor.suggestions.list(vars);
      expect(length).toMatchObject({ key: "answer-length", replaces: { value: "Prefers short answers." } });
      expect(extractor.suggestions.list({ userId: "other" })).toEqual([]);

      await extractor.suggestions.accept(pet!.id, vars);
      expect((await store.list()).find((e) => e.key === "pet")).toMatchObject({ value: "Has a cat named Mochi.", source: "model" });
      extractor.suggestions.dismiss(length!.id, vars);
      expect(extractor.suggestions.list(vars)).toEqual([]);

      // The same proposal again: the dismissed one stays dismissed, the accepted one is a duplicate.
      const again = await extractor.extract(turn("..."), { vars });
      expect(again.outcomes.map((o) => (o.status === "skipped" ? o.reason : o.status))).toEqual(["duplicate", "dismissed"]);
    });

    it("queues by default, writes nothing until accepted, and does not queue the same suggestion twice", async () => {
      const { provider } = mockProvider([{ key: "pet", value: "Has a cat." }]);
      const store = createMemoryMemoryStore();
      const extractor = createMemoryExtractor({ provider, model: "m", store });
      const first = await extractor.extract(turn("..."));
      expect(first.outcomes).toEqual([expect.objectContaining({ key: "pet", status: "queued" })]);
      await extractor.extract(turn("..."));
      expect(extractor.suggestions.list()).toHaveLength(1);
      expect(await store.list()).toEqual([]);
    });

    it("writes straight away only when approval is \"auto\"", async () => {
      const { provider } = mockProvider([{ key: "pet", value: "Has a cat." }]);
      const store = createMemoryMemoryStore();
      const extractor = createMemoryExtractor({ provider, model: "m", store, approval: "auto" });
      expect((await extractor.extract(turn("..."))).outcomes).toEqual([expect.objectContaining({ key: "pet", status: "saved" })]);
      expect(extractor.suggestions.list()).toEqual([]);
      expect((await store.list()).map((e) => e.key)).toEqual(["pet"]);
    });
  });
});

describe("isSameFact", () => {
  it("replaces the word-overlap test", async () => {
    const store = createMemoryMemoryStore();
    await store.set("city", "Lives in Taipei.");
    const { provider } = mockProvider([{ key: "work", value: "Works in Taipei." }]);
    const isSameFact = vi.fn(() => false);
    const result = await createMemoryExtractor({ approval: "auto", provider, model: "m", store, isSameFact }).extract(turn("I work in Taipei"));
    expect(result.outcomes[0]).toMatchObject({ key: "work", status: "saved" });
    expect(isSameFact).toHaveBeenCalledWith(expect.objectContaining({ key: "city" }), { key: "work", value: "Works in Taipei." });
  });
});
