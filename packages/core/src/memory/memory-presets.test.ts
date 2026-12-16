import { afterEach, describe, expect, it, vi } from "vitest";
import { ContextBuilder } from "../context/builder.js";
import { userMessage } from "../content/parts.js";
import type { ContextSource } from "../context/types.js";
import {
  createLocalMemoryStore,
  createMemoryMemoryStore,
  createMemorySource,
  createRecallTool,
  createRememberTool,
  memoryLine,
  rankMemoryByQuery,
  seedMemory,
  type MemoryStore,
} from "./memory.js";
import { scopedMemoryStore } from "./scoped.js";
import { exportMemory, importMemory, MEMORY_SNAPSHOT_FORMAT } from "./snapshot.js";
import { memoryPreset } from "./presets.js";

const ctx = (vars: Record<string, unknown> = {}) => ({ vars, callId: "c" });
const fakeStorage = () => {
  const data = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
  return data;
};
const build = async (sources: ContextSource[], text = "hello", vars = {}) =>
  new ContextBuilder({ identity: "Test agent.", contextWindow: 32_000, sources }).build({ messages: [userMessage(text)], vars });

/** A host store that keeps only key and value, with neither `restore` nor `subscribe`. */
function bareStore(): MemoryStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  let t = 0;
  const stamps = new Map<string, number>();
  return {
    data,
    async list() {
      return [...data].map(([key, value]) => ({ key, value, updatedAt: stamps.get(key)! })).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async set(key, value) {
      data.set(key, value);
      stamps.set(key, ++t);
    },
    async remove(key) {
      data.delete(key);
    },
  };
}

afterEach(() => {
  delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("seeding", () => {
  it("an in-memory store starts from its seed, first fact listed first, marked seed", async () => {
    const store = createMemoryMemoryStore({ seed: { a: "first", b: "second", blank: " " } });
    const listed = await store.list();
    expect(listed.map((e) => e.key)).toEqual(["a", "b"]);
    expect(listed.every((e) => e.source === "seed")).toBe(true);
  });

  it("a localStorage store seeds once, when its key has never been written, and never after a clear", async () => {
    const data = fakeStorage();
    const first = createLocalMemoryStore("k", { seed: [{ key: "lang", value: "zh-TW" }] });
    expect((await first.list()).map((e) => `${e.key}=${e.value}:${e.source}`)).toEqual(["lang=zh-TW:seed"]);
    await first.set("lang", "English", undefined, { source: "user" });
    // A new store over the same key (a reload) does not overwrite the person's edit.
    const reloaded = createLocalMemoryStore("k", { seed: [{ key: "lang", value: "zh-TW" }] });
    expect((await reloaded.list()).map((e) => `${e.value}:${e.source}`)).toEqual(["English:user"]);
    await reloaded.remove("lang");
    expect(data.get("k")).toBe("{}");
    expect(await createLocalMemoryStore("k", { seed: { lang: "zh-TW" } }).list()).toEqual([]);
  });

  it("seedMemory writes into any store only while it lists nothing", async () => {
    const store = bareStore();
    expect(await seedMemory(store, { a: "1", b: "2" })).toBe(true);
    expect((await store.list()).map((e) => e.key)).toEqual(["a", "b"]);
    expect(await seedMemory(store, { c: "3" })).toBe(false);
    expect([...store.data.keys()].sort()).toEqual(["a", "b"]);
    // A store with restore keeps the seed marker.
    const kept = createMemoryMemoryStore();
    await seedMemory(kept, { a: "1" });
    expect((await kept.list())[0]!.source).toBe("seed");
  });
});

describe("entry source", () => {
  it("the remember tool marks model writes, set without meta leaves source out, restore keeps it", async () => {
    const store = createMemoryMemoryStore();
    await createRememberTool(store).execute!({ key: "tone", value: "terse" }, ctx());
    await store.set("plain", "v");
    await store.restore!([{ key: "r", value: "v", updatedAt: 1, source: "user" }, { key: "odd", value: "v", updatedAt: 2, source: "nonsense" as never }]);
    const byKey = Object.fromEntries((await store.list()).map((e) => [e.key, e]));
    expect(byKey.tone!.source).toBe("model");
    expect("source" in byKey.plain!).toBe(false);
    expect(byKey.r!.source).toBe("user");
    expect("source" in byKey.odd!).toBe(false);
  });
});

describe("scopedMemoryStore", () => {
  const make = () => {
    const shared = createMemoryMemoryStore({ seed: { "house-style": "Use metric units.", tone: "Formal." } });
    const created: string[] = [];
    const store = scopedMemoryStore({
      scope: (vars) => vars.userId as string | undefined,
      create: (id) => (created.push(id), createMemoryMemoryStore({ seed: { welcome: `Hello ${id}` } })),
      shared,
    });
    return { store, shared, created };
  };

  it("keeps each scope's facts apart, seeds each scope once, and makes a scope once", async () => {
    const { store, created } = make();
    await store.set("lang", "Rust", { userId: "ann" });
    await store.set("lang", "Go", { userId: "bob" });
    const ann = await store.list({ userId: "ann" });
    const bob = await store.list({ userId: "bob" });
    expect(ann.find((e) => e.key === "lang")!.value).toBe("Rust");
    expect(bob.find((e) => e.key === "lang")!.value).toBe("Go");
    expect(ann.find((e) => e.key === "welcome")!.value).toBe("Hello ann");
    expect(created).toEqual(["ann", "bob"]);
  });

  it("lists shared facts under the scope's own, marked shared, hidden by a scope fact of the same key", async () => {
    const { store } = make();
    await store.list({ userId: "ann" }); // seeds ann's scope
    await new Promise((r) => setTimeout(r, 5));
    await store.set("tone", "Casual.", { userId: "ann" });
    const listed = await store.list({ userId: "ann" });
    expect(listed.map((e) => `${e.key}:${e.source}`)).toEqual(["tone:undefined", "welcome:seed", "house-style:shared"]);
    expect(listed.find((e) => e.key === "tone")!.value).toBe("Casual.");
  });

  it("never writes to shared: removing a shared-only key does nothing, restore drops shared entries", async () => {
    const { store, shared } = make();
    await store.remove("house-style", { userId: "ann" });
    expect((await shared.list()).map((e) => e.key)).toContain("house-style");
    await store.restore!([{ key: "x", value: "v", updatedAt: 1, source: "shared" }, { key: "y", value: "v", updatedAt: 2 }], { userId: "ann" });
    expect((await store.forScope("ann").list()).map((e) => e.key).sort()).toEqual(["welcome", "y"]);
  });

  it("with no scope, reads see only shared and writes throw", async () => {
    const { store } = make();
    expect((await store.list({})).map((e) => e.source)).toEqual(["shared", "shared"]);
    await expect(store.set("k", "v", {})).rejects.toThrow(/scope/);
    const result = await Promise.resolve(createRememberTool(store).execute!({ key: "k", value: "v" }, ctx({}))).catch((e: Error) => e);
    expect(result).toBeInstanceOf(Error);
  });

  it("subscribers hear every scope and the shared layer, and stop after unsubscribe", async () => {
    const { store, shared } = make();
    await store.list({ userId: "ann" }); // ann's store exists before anyone listens
    const listener = vi.fn();
    const off = store.subscribe!(listener);
    await store.set("a", "1", { userId: "ann" });
    await store.set("b", "2", { userId: "carl" }); // made after subscribing
    await shared.set("c", "3");
    expect(listener).toHaveBeenCalledTimes(3);
    off();
    await store.set("a", "2", { userId: "ann" });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("the memory source and the remember tool honour the scope in vars", async () => {
    const { store } = make();
    await createRememberTool(store).execute!({ key: "pet", value: "A cat named Mochi." }, ctx({ userId: "ann" }));
    const forAnn = await build([createMemorySource(store)], "hi", { userId: "ann" });
    const forBob = await build([createMemorySource(store)], "hi", { userId: "bob" });
    expect(forAnn.system).toContain("- pet: A cat named Mochi.");
    expect(forBob.system).not.toContain("Mochi");
    expect(forBob.system).toContain("- house-style: Use metric units.");
  });
});

describe("exportMemory / importMemory", () => {
  it("round-trips facts with their time and source into another store", async () => {
    vi.useFakeTimers();
    try {
      const from = createMemoryMemoryStore();
      vi.setSystemTime(1_000);
      await from.set("a", "1", undefined, { source: "user" });
      vi.setSystemTime(2_000);
      await from.set("b", "2");
      const snapshot = await exportMemory(from);
      expect(snapshot).toMatchObject({ format: MEMORY_SNAPSHOT_FORMAT, version: 1 });
      const json = JSON.stringify(snapshot);
      const to = createMemoryMemoryStore();
      expect(await importMemory(to, json)).toEqual({ written: 2, skipped: 0, removed: 0 });
      expect(await to.list()).toEqual(await from.list());
    } finally {
      vi.useRealTimers();
    }
  });

  it("merge keeps the newer of two facts with the same key; replace starts over", async () => {
    const store = createMemoryMemoryStore();
    await store.restore!([{ key: "a", value: "store-new", updatedAt: 50 }, { key: "b", value: "store-old", updatedAt: 5 }, { key: "keep", value: "k", updatedAt: 1 }]);
    const snapshot = { format: MEMORY_SNAPSHOT_FORMAT, version: 1, exportedAt: 0, entries: [{ key: "a", value: "snap-old", updatedAt: 10 }, { key: "b", value: "snap-new", updatedAt: 10 }] };
    expect(await importMemory(store, snapshot, { mode: "merge" })).toEqual({ written: 1, skipped: 1, removed: 0 });
    expect(Object.fromEntries((await store.list()).map((e) => [e.key, e.value]))).toEqual({ a: "store-new", b: "snap-new", keep: "k" });
    expect(await importMemory(store, snapshot, { mode: "replace" })).toEqual({ written: 2, skipped: 0, removed: 3 });
    expect(Object.fromEntries((await store.list()).map((e) => [e.key, e.value]))).toEqual({ a: "snap-old", b: "snap-new" });
  });

  it("refuses what is not a snapshot before touching the store, and skips malformed or oversized facts", async () => {
    const store = createMemoryMemoryStore({ seed: { a: "1" } });
    await expect(importMemory(store, { entries: [] })).rejects.toThrow(TypeError);
    await expect(importMemory(store, { format: MEMORY_SNAPSHOT_FORMAT, version: 2, entries: [] })).rejects.toThrow(/version/);
    await expect(importMemory(store, { format: MEMORY_SNAPSHOT_FORMAT, version: 1, entries: [] }, { mode: "replace" })).resolves.toMatchObject({ removed: 1 });
    const result = await importMemory(store, {
      format: MEMORY_SNAPSHOT_FORMAT,
      version: 1,
      exportedAt: 0,
      entries: [null, { key: "x" }, { key: "k".repeat(101), value: "v", updatedAt: 1 }, { key: "big", value: "v".repeat(2001), updatedAt: 1 }, { key: "s", value: "v", updatedAt: 1, source: "shared" }, { key: "ok", value: "v", updatedAt: 1 }],
    });
    expect(result).toEqual({ written: 1, skipped: 5, removed: 0 });
  });

  it("works through set for a store without restore, oldest first, and leaves shared facts out", async () => {
    const bare = bareStore();
    await importMemory(bare, { format: MEMORY_SNAPSHOT_FORMAT, version: 1, exportedAt: 0, entries: [{ key: "new", value: "n", updatedAt: 9 }, { key: "old", value: "o", updatedAt: 1 }] });
    expect((await bare.list()).map((e) => e.key)).toEqual(["new", "old"]);
    const scoped = scopedMemoryStore({ scope: () => "me", create: () => createMemoryMemoryStore(), shared: createMemoryMemoryStore({ seed: { s: "shared" } }) });
    await scoped.set("mine", "m", {});
    expect((await exportMemory(scoped, {})).entries.map((e) => e.key)).toEqual(["mine"]);
  });
});

describe("createMemorySource options", () => {
  it("default text is unchanged", async () => {
    const store = createMemoryMemoryStore({ seed: { lang: "Rust" } });
    const built = await build([createMemorySource(store)]);
    expect(built.system).toContain("Things you remember about this user, from earlier conversations:\n- lang: Rust\nApply them without re-asking. Update them with the `remember` tool when they change.");
  });

  it("header and footer can be replaced or left out", async () => {
    const store = createMemoryMemoryStore({ seed: { lang: "Rust" } });
    const built = await build([createMemorySource(store, { header: "Known:", footer: "" })]);
    expect(built.system).toContain("Known:\n- lang: Rust");
    expect(built.system).not.toContain("Apply them");
  });

  it("format draws the layer; an empty string contributes nothing", async () => {
    const store = createMemoryMemoryStore({ seed: { lang: "Rust", tone: "terse" } });
    const format = vi.fn((entries: readonly { key: string; value: string }[], _input: unknown) => `FACTS ${entries.map(memoryLine).join(" | ")}`);
    const built = await build([createMemorySource(store, { format })]);
    expect(built.system).toContain("FACTS - lang: Rust | - tone: terse");
    expect(format.mock.calls[0]![1]).toMatchObject({ query: "hello" });
    const none = await build([createMemorySource(store, { format: () => "" })]);
    expect(none.system).not.toContain("lang");
  });

  it("rank orders before the cap, so the relevant fact is the one kept", async () => {
    const store = createMemoryMemoryStore({ seed: { lang: "Prefers Rust.", diet: "Vegetarian, no mushrooms.", city: "Lives in Taipei." } });
    const source = createMemorySource(store, { maxEntries: 1, rank: (entries, input) => rankMemoryByQuery(entries, input.query) });
    const built = await build([source], "any vegetarian dinner ideas?");
    expect(built.system).toContain("- diet: Vegetarian");
    expect(built.system).not.toContain("- lang:");
  });
});

describe("rankMemoryByQuery", () => {
  it("puts overlapping facts first, ties in the given order, CJK by two-character pieces", () => {
    const entries = [
      { key: "a", value: "喜歡喝咖啡" },
      { key: "b", value: "住在台北" },
      { key: "c", value: "likes tea" },
    ];
    expect(rankMemoryByQuery(entries, "台北哪裡好玩").map((e) => e.key)).toEqual(["b", "a", "c"]);
    expect(rankMemoryByQuery(entries, "tea please").map((e) => e.key)).toEqual(["c", "a", "b"]);
    expect(rankMemoryByQuery(entries, "").map((e) => e.key)).toEqual(["a", "b", "c"]);
  });
});

describe("createRememberTool options", () => {
  it("takes a name, a description and its own limits", async () => {
    const store = createMemoryMemoryStore();
    const tool = createRememberTool(store, { name: "savePreference", description: "Save it.", maxKeyChars: 5, maxValueChars: 10 });
    expect(tool).toMatchObject({ name: "savePreference", description: "Save it.", side: "write" });
    expect(await tool.execute!({ key: "toolong", value: "v" }, ctx())).toMatchObject({ failure: "invalid-input" });
    expect(await tool.execute!({ key: "k", value: "x".repeat(11) }, ctx())).toMatchObject({ failure: "invalid-input" });
    expect(await tool.execute!({ key: "k", value: "x".repeat(10) }, ctx())).toMatchObject({ output: { ok: true } });
  });

  it("allowKeys as a list refuses other keys and is sent as the schema's enum", async () => {
    const store = createMemoryMemoryStore();
    const tool = createRememberTool(store, { allowKeys: ["language", "tone"] });
    expect((tool.inputSchema as { properties: { key: { enum?: string[] } } }).properties.key.enum).toEqual(["language", "tone"]);
    expect(await tool.execute!({ key: "address", value: "x" }, ctx())).toMatchObject({ failure: "invalid-input", output: { error: expect.stringContaining("language, tone") } });
    expect(await tool.execute!({ key: "tone", value: "warm" }, ctx())).toMatchObject({ output: { ok: true } });
  });

  it("allowKeys as a function can refuse with its own words; a throwing one refuses", async () => {
    const store = createMemoryMemoryStore();
    const tool = createRememberTool(store, { allowKeys: (key) => (key.startsWith("pref-") ? true : "Only pref- keys.") });
    expect(await tool.execute!({ key: "x", value: "v" }, ctx())).toMatchObject({ output: { error: "Only pref- keys." } });
    expect(await tool.execute!({ key: "pref-x", value: "v" }, ctx())).toMatchObject({ output: { ok: true } });
    const throwing = createRememberTool(store, {
      allowKeys: () => {
        throw new Error("boom");
      },
    });
    expect(await throwing.execute!({ key: "a", value: "v" }, ctx())).toMatchObject({ failure: "invalid-input" });
  });

  it("forget: false makes value required and never removes", async () => {
    const store = createMemoryMemoryStore({ seed: { a: "1" } });
    const tool = createRememberTool(store, { forget: false });
    expect((tool.inputSchema as { required: string[] }).required).toEqual(["key", "value"]);
    expect(tool.description).not.toContain("null");
    expect(await tool.execute!({ key: "a", value: null }, ctx())).toMatchObject({ failure: "invalid-input" });
    expect(await store.list()).toHaveLength(1);
  });

  it("requireApproval makes it a confirm tool with approval wording for both acts", () => {
    const tool = createRememberTool(createMemoryMemoryStore(), { requireApproval: true });
    expect(tool.side).toBe("confirm");
    expect(tool.approval!({ key: "tone", value: "warm" })).toMatchObject({ title: "Remember this?", description: "warm", confirmLabel: "Remember" });
    expect(tool.approval!({ key: "tone", value: null })).toMatchObject({ title: "Forget this?", confirmLabel: "Forget" });
  });
});

describe("createRecallTool", () => {
  it("is a read that returns the newest facts up to its limit, or one fact by key", async () => {
    vi.useFakeTimers();
    try {
      const store = createMemoryMemoryStore();
      for (let i = 0; i < 7; i += 1) {
        vi.setSystemTime(1_000 + i);
        await store.set(`k${i}`, `v${i}`);
      }
      const tool = createRecallTool(store);
      expect(tool).toMatchObject({ name: "recallMemory", side: "read" });
      const out = (await tool.execute!({}, ctx())) as { memories: { key: string }[] };
      expect(out.memories.map((m) => m.key)).toEqual(["k6", "k5", "k4", "k3", "k2"]);
      expect(await tool.execute!({ key: "k1" }, ctx())).toEqual({ memories: [{ key: "k1", value: "v1" }] });
      expect(await tool.execute!({ key: "missing" }, ctx())).toEqual({ memories: [] });
      expect(tool.display!.summary!(out)).toBe("5 memories");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ranks by `about` when given a rank, and takes name, limit and scope from vars", async () => {
    const store = scopedMemoryStore({ scope: (v) => v.userId as string, create: () => createMemoryMemoryStore() });
    await store.set("food", "Loves ramen.", { userId: "ann" });
    await store.set("city", "Lives in Tainan.", { userId: "ann" });
    const tool = createRecallTool(store, { name: "recall", limit: 1, rank: rankMemoryByQuery });
    expect(tool.name).toBe("recall");
    expect(await tool.execute!({ about: "ramen tonight" }, ctx({ userId: "ann" }))).toEqual({ memories: [{ key: "food", value: "Loves ramen." }] });
    expect(await tool.execute!({ about: "ramen" }, ctx({ userId: "bob" }))).toEqual({ memories: [] });
  });
});

describe("memoryPreset", () => {
  it("preferences: remember + recall, a short layer whose footer names the write tool", async () => {
    const store = createMemoryMemoryStore({ seed: { lang: "zh-TW" } });
    const memory = memoryPreset("preferences", { store });
    expect(memory.toolNames).toEqual(["recallMemory", "remember"]);
    expect(memory.skills).toEqual([]);
    const tooLong = await memory.tools[1]!.execute!({ key: "x", value: "v".repeat(501) }, ctx());
    expect(tooLong).toMatchObject({ failure: "invalid-input" });
    // The seed is stamped when the store is made; a set in the same millisecond would tie with it
    // and, newest first, sometimes push one k out of the 20.
    await new Promise((r) => setTimeout(r, 2));
    for (let i = 0; i < 30; i += 1) await store.set(`k${i}`, "v");
    const built = await build([memory.source]);
    expect(built.system).toContain("The user's saved preferences");
    expect(built.system.match(/^- k\d+: v$/gm)).toHaveLength(20);
  });

  it("a renamed remember tool is the one the footer names", async () => {
    const store = createMemoryMemoryStore({ seed: { lang: "zh-TW" } });
    const memory = memoryPreset("preferences", { store, remember: { name: "savePreference" }, recall: false });
    expect(memory.toolNames).toEqual(["savePreference"]);
    expect((await build([memory.source])).system).toContain("Update them with the `savePreference` tool");
  });

  it("companion: a skill that names both tools, always on", () => {
    const memory = memoryPreset("companion", { store: createMemoryMemoryStore(), recall: { name: "recall" } });
    expect(memory.toolNames).toEqual(["recall", "remember"]);
    expect(memory.skills).toHaveLength(1);
    expect(memory.skills[0]).toMatchObject({ id: "companion-memory", mode: "always", tools: ["recall", "remember"] });
    expect(memory.skills[0]!.body).toContain("`recall`");
    expect(memoryPreset("companion", { store: createMemoryMemoryStore(), skill: false }).skills).toEqual([]);
    expect(memoryPreset("companion", { store: createMemoryMemoryStore(), skill: { id: "mine" } }).skills[0]!.id).toBe("mine");
  });

  it("readonly: facts in context, no write tool even when asked, recall only on request", async () => {
    const store = createMemoryMemoryStore({ seed: { plan: "Pro plan." } });
    const memory = memoryPreset("readonly", { store, remember: {} });
    expect(memory.tools).toEqual([]);
    const built = await build([memory.source]);
    expect(built.system).toContain("- plan: Pro plan.");
    expect(built.system).toContain("You cannot change them");
    expect(built.system).not.toContain("`remember`");
    expect(memoryPreset("readonly", { store, recall: {} }).toolNames).toEqual(["recallMemory"]);
  });

  it("source options merge over the preset's; an unknown preset throws", async () => {
    const store = createMemoryMemoryStore({ seed: { a: "1" } });
    const memory = memoryPreset("preferences", { store, source: { id: "prefs", header: "Prefs:" } });
    const built = await build([memory.source]);
    expect(built.system).toContain("Prefs:\n- a: 1");
    expect(built.trace.entries.some((e) => e.id === "prefs" && e.status === "included")).toBe(true);
    expect(() => memoryPreset("nope" as never, { store })).toThrow(/Unknown memory preset/);
  });
});
