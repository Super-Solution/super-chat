import { describe, expect, it, vi } from "vitest";
import { createMemoryMemoryStore, type MemoryEntry, type MemoryStore } from "@supersolutions/super-chat-core";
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
    for (const method of ["list", "set", "remove"] as const) {
      const original = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
      (store as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
        seen.push(args[args.length - 1]);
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
