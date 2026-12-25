import { describe, expect, it } from "vitest";
import {
  BUILTIN_THREAD_STATUSES,
  createThreadStatuses,
  dateBucket,
  filterThreads,
  groupThreads,
  sortThreads,
  threadIsUnread,
} from "./thread-list.js";
import type { ThreadMeta } from "./threads.js";

const NOW = new Date(2026, 11, 25, 15, 0, 0).getTime();
const DAY = 86_400_000;
const meta = (id: string, over: Partial<ThreadMeta> = {}): ThreadMeta => ({ id, title: id, createdAt: NOW - 100 * DAY, updatedAt: NOW - 1000, messageCount: 2, ...over });

describe("thread statuses", () => {
  it("the kit's own are running, unread and archived", () => {
    expect(BUILTIN_THREAD_STATUSES.map((s) => s.id)).toEqual(["running", "unread", "archived"]);
    const set = createThreadStatuses();
    expect(set.assignable.map((s) => s.id)).toEqual(["archived"]);
  });

  it("a host adds its own, assigned or derived, and may reword a built-in", () => {
    const set = createThreadStatuses([
      { id: "waiting", label: "Waiting for client", tone: "warning" },
      { id: "stale", label: "Stale", kind: "derived", test: (t, ctx) => (ctx.now ?? 0) - t.updatedAt > 7 * DAY },
      { id: "archived", label: "Closed" },
    ]);
    expect(set.assignable.map((s) => s.id)).toEqual(["archived", "waiting"]);
    expect(set.get("archived")).toMatchObject({ label: "Closed", builtin: true, hidden: true });
    expect(set.derivedFor(meta("a", { updatedAt: NOW - 10 * DAY }), { now: NOW }).map((s) => s.id)).toEqual(["stale"]);
    expect(set.derivedFor(meta("a"), { now: NOW })).toEqual([]);
  });

  it("omit drops a built-in; a malformed entry is skipped, not thrown on", () => {
    const set = createThreadStatuses(
      [{ id: "", label: "x" }, { id: "d", label: "D", kind: "derived" }, null as never, { id: "ok", label: "OK" }],
      { omit: ["archived", "unread"] },
    );
    expect(set.all.map((s) => s.id)).toEqual(["running", "ok"]);
  });

  it("running and unread are derived from the context and the read mark", () => {
    const set = createThreadStatuses();
    const t = meta("t", { updatedAt: 500, readAt: 100 });
    expect(threadIsUnread(t)).toBe(true);
    expect(set.derivedFor(t, { running: [] }).map((s) => s.id)).toEqual(["unread"]);
    expect(set.derivedFor(t, { running: new Set(["t"]) }).map((s) => s.id)).toEqual(["running"]);
    expect(threadIsUnread(meta("old"))).toBe(false); // saved before readAt existed
  });

  it("a predicate that throws means not this status", () => {
    const set = createThreadStatuses([{ id: "bad", label: "Bad", kind: "derived", test: () => { throw new Error("x"); } }]);
    expect(set.derivedFor(meta("a"))).toEqual([]);
  });

  it("a stored status the registry lost shows as a plain one, not nothing", () => {
    const set = createThreadStatuses();
    expect(set.assignedOf(meta("a", { status: "gone" }))).toEqual({ id: "gone", label: "gone", tone: "neutral" });
    expect(set.assignedOf(meta("a"))).toBeUndefined();
    expect(set.assignedOf(meta("a", { status: "running" }))).toBeUndefined(); // a derived id is never an assigned one
  });
});

describe("filterThreads", () => {
  const set = createThreadStatuses([{ id: "waiting", label: "Waiting" }]);
  const threads = [
    meta("a", { title: "Lease review" }),
    meta("b", { title: "ＮＤＡ draft", status: "waiting" }),
    meta("c", { title: "Old matter", status: "archived" }),
    meta("d", { title: "Unseen reply", updatedAt: 900, readAt: 100 }),
  ];

  it("leaves hidden (archived) threads out by default, and finds them when filtered to the status", () => {
    expect(filterThreads(threads, set).map((t) => t.id)).toEqual(["a", "b", "d"]);
    expect(filterThreads(threads, set, { status: "archived" }).map((t) => t.id)).toEqual(["c"]);
    expect(filterThreads(threads, set, { status: "all" }).map((t) => t.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("filters by a derived status", () => {
    expect(filterThreads(threads, set, { status: "unread" }).map((t) => t.id)).toEqual(["d"]);
    expect(filterThreads(threads, set, { status: "nope" })).toEqual([]);
  });

  it("matches every word of the query against the title, width- and case-folded", () => {
    expect(filterThreads(threads, set, { query: "lease REVIEW" }).map((t) => t.id)).toEqual(["a"]);
    expect(filterThreads(threads, set, { query: "nda" }).map((t) => t.id)).toEqual(["b"]);
    expect(filterThreads(threads, set, { query: "nda lease" })).toEqual([]);
    expect(filterThreads(threads, set, { query: "x", match: (t) => t.id === "d" }).map((t) => t.id)).toEqual(["d"]);
  });
});

describe("sortThreads and groupThreads", () => {
  const set = createThreadStatuses([{ id: "waiting", label: "Waiting" }, { id: "review", label: "Review" }]);
  const list = [
    meta("today", { updatedAt: NOW - 3_600_000 }),
    meta("yest", { updatedAt: NOW - DAY }),
    meta("week", { updatedAt: NOW - 4 * DAY }),
    meta("month", { updatedAt: NOW - 20 * DAY }),
    meta("older", { updatedAt: NOW - 90 * DAY }),
    meta("p1", { updatedAt: NOW - 50 * DAY, pinnedAt: 10 }),
    meta("p2", { updatedAt: NOW - 60 * DAY, pinnedAt: 20 }),
  ];

  it("pinned first, the latest pin on top, then newest first", () => {
    expect(sortThreads(list).map((t) => t.id)).toEqual(["p2", "p1", "today", "yest", "week", "month", "older"]);
    expect(sortThreads(list, { pinnedFirst: false }).map((t) => t.id)[0]).toBe("today");
    expect(sortThreads([meta("b", { title: "b" }), meta("a", { title: "a" })], { by: "title" }).map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("buckets by local calendar day", () => {
    expect(dateBucket(NOW - 1000, NOW)).toBe("today");
    expect(dateBucket(new Date(2026, 11, 24, 23, 59).getTime(), NOW)).toBe("yesterday");
    expect(dateBucket(NOW - 4 * DAY, NOW)).toBe("week");
    expect(dateBucket(NOW - 20 * DAY, NOW)).toBe("month");
    expect(dateBucket(NOW - 40 * DAY, NOW)).toBe("older");
  });

  it("groups by date with the pinned group first, skipping empty buckets", () => {
    const g = groupThreads(sortThreads(list), "date", set, NOW);
    expect(g.map((x) => x.id)).toEqual(["pinned", "today", "yesterday", "week", "month", "older"]);
    expect(g[0]!.items.map((t) => t.id)).toEqual(["p2", "p1"]);
  });

  it("groups by status in registry order, the unlabelled last, and keeps a lost status's threads together", () => {
    const threads = [meta("a"), meta("b", { status: "review" }), meta("c", { status: "waiting" }), meta("d", { status: "gone" })];
    expect(groupThreads(threads, "status", set, NOW).map((x) => [x.id, x.items.map((t) => t.id)])).toEqual([
      ["waiting", ["c"]],
      ["review", ["b"]],
      ["gone", ["d"]],
      ["none", ["a"]],
    ]);
  });

  it("none keeps one flat list in the order given", () => {
    expect(groupThreads(list, "none", set, NOW)).toEqual([{ id: "all", kind: "all", items: list }]);
    expect(groupThreads([], "none", set, NOW)).toEqual([]);
  });
});
