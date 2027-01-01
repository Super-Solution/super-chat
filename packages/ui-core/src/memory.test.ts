import { describe, expect, it, vi } from "vitest";
import { createMemoryMemoryStore, scopedMemoryStore, type MemoryEntry, type MemoryStore } from "@supersolutions/super-harness-core";
import { createMemoryManager, memoryNotesOf } from "./memory.js";

/** Lets the manager's pending lists settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

/** A host store with neither `subscribe` nor `restore`, as a host's own store may well be. */
function plainStore(): MemoryStore & { data: Map<string, MemoryEntry> } {
  const data = new Map<string, MemoryEntry>();
  let clock = 0;
  return {
    data,
    async list() {
      return [...data.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async set(key, value) {
      data.set(key, { key, value, updatedAt: ++clock });
    },
    async remove(key) {
      data.delete(key);
    },
  };
}

describe("createMemoryManager", () => {
  it("lists on first subscribe, newest first, and follows the store's change notification", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const store = createMemoryMemoryStore();
      vi.setSystemTime(1_000);
      await store.set("a", "first");
      vi.setSystemTime(2_000);
      await store.set("b", "second");
      const manager = createMemoryManager(store);
      expect(manager.get().status).toBe("loading");
      const listener = vi.fn();
      const off = manager.subscribe(listener);
      await settle();
      expect(manager.get().status).toBe("ready");
      expect(manager.get().entries.map((e) => e.key)).toEqual(["b", "a"]);

      // The model writes through the store, not through the manager: the screen still follows.
      vi.setSystemTime(3_000);
      await store.set("c", "third");
      await settle();
      expect(manager.get().entries.map((e) => e.key)).toEqual(["c", "b", "a"]);

      off();
      await store.set("d", "fourth");
      await settle();
      expect(manager.get().entries).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("edits, deletes and undoes a delete back to the same place", async () => {
    const store = createMemoryMemoryStore();
    await store.set("a", "first");
    await new Promise((r) => setTimeout(r, 2));
    await store.set("b", "second");
    const manager = createMemoryManager(store);
    manager.subscribe(() => {});
    await settle();

    await manager.update("a", "  edited  ");
    expect(manager.get().entries.find((e) => e.key === "a")?.value).toBe("edited");

    const before = manager.get().entries;
    await manager.remove("b");
    expect(manager.get().entries.map((e) => e.key)).toEqual(["a"]);
    expect(manager.get().removed).toEqual({ kind: "one", entries: [before.find((e) => e.key === "b")] });

    await manager.undo();
    expect(manager.get().entries).toEqual(before);
    expect(manager.get().removed).toBeNull();
  });

  it("refuses an empty edit instead of storing a blank fact", async () => {
    const store = createMemoryMemoryStore();
    await store.set("a", "first");
    const manager = createMemoryManager(store);
    manager.subscribe(() => {});
    await settle();
    await manager.update("a", "   ");
    expect((await store.list())[0]?.value).toBe("first");
  });

  it("clears everything, including a fact written since the list was shown, and undoes the clear", async () => {
    const store = plainStore();
    await store.set("a", "1");
    await store.set("b", "2");
    const manager = createMemoryManager(store);
    manager.subscribe(() => {});
    await settle();
    await store.set("c", "3"); // a plain store says nothing; the manager has not seen it

    await manager.clear();
    expect(store.data.size).toBe(0);
    expect(manager.get().entries).toEqual([]);
    expect(manager.get().removed?.kind).toBe("all");
    expect(manager.get().removed?.entries).toHaveLength(3);

    // No `restore`: put back with `set`, oldest first, so the order survives.
    await manager.undo();
    expect(manager.get().entries.map((e) => e.key)).toEqual(["c", "b", "a"]);
  });

  it("a host store without subscribe refreshes after its own edits and on refresh()", async () => {
    const store = plainStore();
    const manager = createMemoryManager(store);
    manager.subscribe(() => {});
    await settle();
    expect(manager.get().entries).toEqual([]);
    await store.set("a", "1");
    await manager.refresh();
    expect(manager.get().entries.map((e) => e.key)).toEqual(["a"]);
  });

  it("reports a failed load and a failed save without dropping what is shown", async () => {
    const store = plainStore();
    await store.set("a", "1");
    let failList = true;
    const list = store.list.bind(store);
    store.list = async (v) => {
      if (failList) throw new Error("offline");
      return list(v);
    };
    const manager = createMemoryManager(store);
    manager.subscribe(() => {});
    await settle();
    expect(manager.get()).toMatchObject({ status: "error", failure: "load" });

    failList = false;
    await manager.refresh();
    expect(manager.get()).toMatchObject({ status: "ready", failure: null });

    store.set = async () => {
      throw new Error("quota");
    };
    await manager.update("a", "2");
    expect(manager.get().failure).toBe("save");
    expect(manager.get().entries.map((e) => e.value)).toEqual(["1"]);
  });

  it("passes the host's vars to every store call", async () => {
    const store = plainStore();
    const seen: unknown[] = [];
    // Where `vars` sits in each method's arguments (`set` may take a `meta` after it).
    const varsAt = { list: 0, set: 2, remove: 1 } as const;
    for (const method of ["list", "set", "remove"] as const) {
      const original = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
      (store as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
        seen.push(args[varsAt[method]]);
        return original(...args);
      };
    }
    const manager = createMemoryManager(store, { vars: { userId: "u1" } });
    manager.subscribe(() => {});
    await settle();
    await store.set("a", "1", { userId: "u1" });
    await manager.update("a", "2");
    await manager.remove("a");
    expect(seen.every((v) => (v as { userId?: string })?.userId === "u1")).toBe(true);
  });

  it("a list that comes back late does not overwrite a newer one", async () => {
    const store = plainStore();
    const resolvers: ((entries: MemoryEntry[]) => void)[] = [];
    store.list = () => new Promise((r) => resolvers.push(r));
    const manager = createMemoryManager(store);
    manager.subscribe(() => {});
    void manager.refresh();
    resolvers[1]!([{ key: "new", value: "v", updatedAt: 2 }]);
    await settle();
    resolvers[0]!([{ key: "old", value: "v", updatedAt: 1 }]);
    await settle();
    expect(manager.get().entries.map((e) => e.key)).toEqual(["new"]);
  });
});

describe("createMemoryManager with sources and shared facts", () => {
  it("an edit marks the fact as the person's; undo puts back a deleted fact's source", async () => {
    const store = createMemoryMemoryStore({ seed: { lang: "zh-TW", tone: "warm" } });
    const manager = createMemoryManager(store);
    manager.subscribe(() => {});
    await settle();
    await manager.update("lang", "English");
    expect((await store.list()).find((e) => e.key === "lang")!.source).toBe("user");
    await manager.remove("tone");
    await manager.undo();
    expect((await store.list()).find((e) => e.key === "tone")!.source).toBe("seed");
  });

  it("leaves shared facts alone: no edit, no delete, and clear keeps them", async () => {
    const shared = createMemoryMemoryStore({ seed: { policy: "Metric units." } });
    const vars = { userId: "ann" };
    const store = scopedMemoryStore({ scope: (v) => v.userId as string, create: () => createMemoryMemoryStore(), shared });
    await store.set("mine", "v", vars);
    const manager = createMemoryManager(store, { vars });
    manager.subscribe(() => {});
    await settle();
    expect(manager.get().entries.map((e) => `${e.key}:${e.source ?? ""}`)).toEqual(["mine:", "policy:shared"]);
    await manager.update("policy", "Imperial.");
    await manager.remove("policy");
    expect(manager.get().failure).toBeNull();
    await manager.clear();
    expect(manager.get().removed?.entries.map((e) => e.key)).toEqual(["mine"]);
    expect(manager.get().entries.map((e) => e.key)).toEqual(["policy"]);
    expect((await shared.list())[0]!.value).toBe("Metric units.");
  });
});

describe("memoryNotesOf", () => {
  const result = (name: string, output: unknown, failure?: "invalid-input") =>
    ({ type: "tool-result", callId: `c-${name}-${JSON.stringify(output)}`, name, output, ...(failure ? { failure } : {}) }) as const;

  it("reads remembered and forgot from the remember tool's own result", () => {
    const notes = memoryNotesOf([
      { type: "text", text: "hi" },
      result("remember", { ok: true, remembered: { key: "lang", value: "Rust" } }),
      result("functions.remember", { ok: true, forgot: "tone" }),
    ]);
    expect(notes.map((n) => [n.type, n.key])).toEqual([
      ["remembered", "lang"],
      ["forgot", "tone"],
    ]);
  });

  it("says nothing for a refused call, another tool or an unexpected output", () => {
    expect(
      memoryNotesOf([
        result("remember", { ok: false, error: "`key` is required." }, "invalid-input"),
        result("remember", { ok: false }),
        result("recallMemory", { ok: true, remembered: { key: "x", value: "y" } }),
        result("remember", null),
        result("remember", "done"),
      ]),
    ).toEqual([]);
  });
});

describe("createMemoryManager suggestions", () => {
  /** An extractor whose scripted model always proposes one fact, queued for approval. */
  async function queued(store: MemoryStore, vars?: Record<string, unknown>) {
    const { createMemoryExtractor } = await import("@supersolutions/super-harness-core");
    const provider = {
      id: "mock",
      generate: async () => ({ parts: [{ type: "text", text: JSON.stringify({ facts: [{ key: "pet", value: "Has a cat named Mochi." }] }) }], finishReason: "stop", usage: {}, modelId: "m" }),
    } as never;
    const extractor = createMemoryExtractor({ provider, model: "m", store, approval: "queue" });
    await extractor.extract([{ id: "u", role: "user", parts: [{ type: "text", text: "My cat is called Mochi." }] }], { vars });
    return extractor;
  }

  it("lists the queue, follows it, and accepting writes the fact", async () => {
    const store = createMemoryMemoryStore();
    const vars = { userId: "u1" };
    const extractor = await queued(store, vars);
    const manager = createMemoryManager(store, { vars, suggestions: extractor.suggestions });
    const seen = vi.fn();
    manager.subscribe(seen);
    await settle();
    expect(manager.get().suggestions.map((s) => s.key)).toEqual(["pet"]);
    await manager.acceptSuggestion(manager.get().suggestions[0]!.id);
    expect(manager.get().suggestions).toEqual([]);
    expect(manager.get().entries).toEqual([expect.objectContaining({ key: "pet", source: "model" })]);
  });

  it("dismissing drops it without writing", async () => {
    const store = createMemoryMemoryStore();
    const extractor = await queued(store);
    const manager = createMemoryManager(store, { suggestions: extractor.suggestions });
    manager.subscribe(() => {});
    manager.dismissSuggestion(manager.get().suggestions[0]!.id);
    expect(manager.get().suggestions).toEqual([]);
    expect(await store.list()).toEqual([]);
  });

  it("is empty without a queue", () => {
    const manager = createMemoryManager(createMemoryMemoryStore());
    expect(manager.get().suggestions).toEqual([]);
  });
});
