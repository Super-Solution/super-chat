import { afterEach, describe, expect, it } from "vitest";
import { createLocalFileStore } from "./files.js";
import { createLocalJobStore, reap } from "./jobs.js";
import { createLocalDocumentStore } from "../documents/store.js";

const data = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => data.get(k) ?? null,
  setItem: (k: string, v: string) => void data.set(k, v),
  removeItem: (k: string) => void data.delete(k),
};
afterEach(() => data.clear());

describe("localStorage job store reads data it did not write", () => {
  const job = (id: string) => ({ handle: { id, provider: "p" }, status: "in_progress", threadId: "t", createdAt: Date.now(), updatedAt: Date.now() });

  it("ignores entries of another shape, and reap does not throw on them", async () => {
    const store = createLocalJobStore("j");
    data.set("j:index", JSON.stringify(["ok", "empty", "nohandle", "num", "nulljob", "badstatus", "nocreated"]));
    data.set("j:ok", JSON.stringify(job("ok")));
    data.set("j:empty", "{}");
    data.set("j:nohandle", JSON.stringify({ status: "queued", createdAt: 1 }));
    data.set("j:num", "5");
    data.set("j:nulljob", "null");
    data.set("j:badstatus", JSON.stringify({ ...job("badstatus"), status: 7 }));
    data.set("j:nocreated", JSON.stringify({ ...job("nocreated"), createdAt: "yesterday" }));

    expect((await store.list()).map((j) => j.handle.id)).toEqual(["ok"]);
    await expect(reap(store)).resolves.toHaveLength(1);
  });
});

describe("localStorage file store reads data it did not write", () => {
  const file = (id: string) => ({ ref: { kind: "providerFile" as const, id, provider: "p" }, filename: `${id}.txt`, createdAt: 1 });

  it("keeps entries shaped like a file and drops the rest", async () => {
    data.set("f", JSON.stringify({ a: file("a"), junk: 5, nul: null, noref: { filename: "x", createdAt: 1 }, arr: [] }));
    expect((await createLocalFileStore("f").list()).map((f) => f.ref.id)).toEqual(["a"]);
    data.set("f", JSON.stringify([file("a")]));
    expect(await createLocalFileStore("f").list()).toEqual([]);
  });

  it('stores a file whose id is "__proto__"', async () => {
    const store = createLocalFileStore("f");
    await store.put(file("__proto__"));
    await store.put(file("b"));
    expect((await store.list()).map((f) => f.ref.id).sort()).toEqual(["__proto__", "b"]);
    expect((await store.get("__proto__"))?.filename).toBe("__proto__.txt");
    await store.remove("__proto__");
    expect((await store.list()).map((f) => f.ref.id)).toEqual(["b"]);
  });
});

describe("localStorage document store reads data it did not write", () => {
  const snap = (id: string, revision = 1) => ({ id, title: id, markdown: `# ${id}`, revision, createdAt: 1, updatedAt: 1 });

  it("keeps well-formed documents and drops everything else, for any wrong shape", async () => {
    const cases: [unknown, string[]][] = [
      [{ docs: 5, past: "x" }, []],
      [{ docs: [snap("a")], past: [] }, []],
      [[1, 2], []],
      [7, []],
      ["s", []],
      [{ docs: { a: null, b: 5, c: {}, d: { id: "d" }, ok: snap("ok") }, past: { ok: "no", z: [null, 3, snap("z")] } }, ["ok"]],
    ];
    for (const [stored, ids] of cases) {
      data.set("d", JSON.stringify(stored));
      const store = createLocalDocumentStore("d");
      expect((await store.list()).map((x) => x.id)).toEqual(ids);
      await expect(store.history("ok")).resolves.toEqual([]);
    }
    data.set("d", JSON.stringify({ docs: { z: snap("z") }, past: { z: [null, 3, snap("z", 0)] } }));
    expect((await createLocalDocumentStore("d").history("z")).map((x) => x.revision)).toEqual([0]);
  });

  it('stores documents whose id is "__proto__", "constructor" or "toString", and finds only those', async () => {
    const store = createLocalDocumentStore("d");
    expect(await store.get("constructor")).toBeUndefined();
    expect(await store.get("toString")).toBeUndefined();
    expect(await store.history("constructor")).toEqual([]);
    for (const id of ["__proto__", "constructor", "toString"]) {
      const doc = await store.create({ title: id, markdown: "a", id });
      expect((await store.get(id))?.markdown).toBe("a");
      expect((await store.update(id, "b", doc.revision)).revision).toBe(doc.revision + 1);
      expect((await store.history(id)).map((x) => x.markdown)).toEqual(["a"]);
    }
    expect((await store.list()).map((x) => x.id).sort()).toEqual(["__proto__", "constructor", "toString"]);
    await store.remove("__proto__");
    expect((await store.list()).map((x) => x.id).sort()).toEqual(["constructor", "toString"]);
  });

  describe("when the browser refuses to store more (quota, private mode)", () => {
    const limit = (chars: number) => {
      const real = (globalThis as { localStorage: Storage }).localStorage;
      (globalThis as { localStorage: unknown }).localStorage = {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => {
          if (v.length > chars) throw new DOMException("full", "QuotaExceededError");
          data.set(k, v);
        },
        removeItem: (k: string) => void data.delete(k),
      };
      return () => void ((globalThis as { localStorage: unknown }).localStorage = real);
    };

    it("drops the undo history first, so the document itself is still saved", async () => {
      const restore = limit(1500);
      try {
        const store = createLocalDocumentStore("q");
        const doc = await store.create({ title: "t", markdown: "x".repeat(400), id: "a" });
        let rev = doc.revision;
        for (let i = 0; i < 6; i++) rev = (await store.update("a", `${i}`.repeat(400), rev)).revision;
        expect(JSON.parse(data.get("q") ?? "{}").docs.a.revision).toBe(rev);
        expect((await createLocalDocumentStore("q").get("a"))?.revision).toBe(rev);
      } finally {
        restore();
      }
    });

    it("keeps a document that cannot be stored at all for the session instead of losing it", async () => {
      const restore = limit(10);
      try {
        const store = createLocalDocumentStore("q2");
        const doc = await store.create({ title: "t", markdown: "x".repeat(400), id: "a" });
        expect((await store.get("a"))?.markdown).toBe("x".repeat(400));
        const next = await store.update("a", "y".repeat(400), doc.revision);
        expect((await store.get("a"))?.revision).toBe(next.revision);
        expect((await store.history("a")).map((h) => h.revision)).toEqual([doc.revision]);
        expect((await store.list()).map((d) => d.id)).toEqual(["a"]);
        await store.remove("a");
        expect(await store.get("a")).toBeUndefined();
      } finally {
        restore();
      }
    });

    it("keeps documents for the session when there is no localStorage at all", async () => {
      const real = (globalThis as { localStorage?: unknown }).localStorage;
      delete (globalThis as { localStorage?: unknown }).localStorage;
      try {
        const store = createLocalDocumentStore("q3");
        await store.create({ title: "t", markdown: "kept", id: "a" });
        expect((await store.get("a"))?.markdown).toBe("kept");
      } finally {
        (globalThis as { localStorage?: unknown }).localStorage = real;
      }
    });
  });
});
