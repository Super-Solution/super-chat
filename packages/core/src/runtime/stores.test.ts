import { afterEach, describe, expect, it } from "vitest";
import { createLocalFileStore } from "./files.js";
import { createLocalJobStore, reap } from "./jobs.js";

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
