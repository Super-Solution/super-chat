// What a thread picker needs that is not storage: which statuses exist, what is unread, what a search matches,
// how the list is ordered and grouped. Pure functions over `ThreadMeta`, so a host with its own list UI (a native
// app, a sidebar of its own) uses the same rules the kit's `ThreadList` does.
//
// Statuses are data, not an enum. The kit registers three of its own (running, unread, archived); a host adds
// the ones its work has ("waiting for client", "in review") and may reword, recolour or drop the built-in ones.
// Two kinds, because they are different things:
//   - assigned: stored in `meta.status`; a person picks it from a menu (archived, and every status a host adds).
//   - derived:  computed from the thread and the moment (running, unread); shown, never picked, never stored.

import type { ThreadMeta } from "./threads.js";

export type ThreadStatusTone = "neutral" | "info" | "success" | "warning" | "danger" | "accent";

export type ThreadStatusContext = {
  /** Ids of threads with a run in flight right now. The running status reads this. */
  running?: ReadonlySet<string> | readonly string[];
  /** The moment to judge by; default `Date.now()`. */
  now?: number;
};

export type ThreadStatus = {
  /** Stable key, stored in `meta.status` for an assigned status. */
  id: string;
  /** English by default; the UI's own labels table can reword the built-in ones. */
  label: string;
  tone?: ThreadStatusTone;
  /** `assigned` (default) is stored and picked by a person; `derived` is computed by `test`. */
  kind?: "assigned" | "derived";
  /** Derived only: whether the status holds for this thread now. A derived status without it is ignored. */
  test?: (thread: ThreadMeta, ctx: ThreadStatusContext) => boolean;
  /** A derived status that is happening right now: the list may draw it with motion (and still, under reduced motion). */
  live?: boolean;
  /** Threads with this assigned status are left out of the default list (an archive). They show when the list is filtered to it. */
  hidden?: boolean;
  /** Set on the statuses the kit registers itself. */
  builtin?: boolean;
};

function runningIds(ctx: ThreadStatusContext): ReadonlySet<string> {
  const r = ctx.running;
  return r instanceof Set ? r : new Set(r ?? []);
}

/** Read up to a point earlier than the last update. A thread that never had a read mark reads as read. */
export function threadIsUnread(thread: ThreadMeta): boolean {
  return typeof thread.readAt === "number" && thread.readAt < thread.updatedAt;
}

export const BUILTIN_THREAD_STATUSES: readonly ThreadStatus[] = [
  { id: "running", label: "Running", tone: "info", kind: "derived", live: true, builtin: true, test: (t, ctx) => runningIds(ctx).has(t.id) },
  { id: "unread", label: "Unread", tone: "accent", kind: "derived", builtin: true, test: (t, ctx) => threadIsUnread(t) && !runningIds(ctx).has(t.id) },
  { id: "archived", label: "Archived", tone: "neutral", kind: "assigned", builtin: true, hidden: true },
];

export type ThreadStatusSet = {
  /** Every status, built-ins first in their own order, then the host's in the order given. */
  readonly all: readonly ThreadStatus[];
  /** The ones a person can pick for a thread. */
  readonly assignable: readonly ThreadStatus[];
  get(id: string): ThreadStatus | undefined;
  /** The thread's assigned status. An id the registry no longer knows comes back as a plain neutral status named by its id, so nothing disappears quietly. */
  assignedOf(thread: ThreadMeta): ThreadStatus | undefined;
  /** The derived statuses that hold for the thread now, in registry order. */
  derivedFor(thread: ThreadMeta, ctx?: ThreadStatusContext): ThreadStatus[];
};

/**
 * The registry a list works from. `extra` adds statuses; one with a built-in's id replaces it (reword "Archived", make
 * "Unread" a different tone). `omit` removes ids, built-in or not. A malformed entry (no id, a derived one with no
 * `test`) is skipped rather than thrown on: a status list is configuration, and a bad line must not blank a thread picker.
 */
export function createThreadStatuses(extra: readonly ThreadStatus[] = [], options: { omit?: readonly string[] } = {}): ThreadStatusSet {
  const byId = new Map<string, ThreadStatus>();
  for (const s of BUILTIN_THREAD_STATUSES) byId.set(s.id, s);
  for (const s of extra) {
    if (!s || typeof s.id !== "string" || !s.id.trim() || typeof s.label !== "string") continue;
    if (s.kind === "derived" && typeof s.test !== "function") continue;
    const prior = byId.get(s.id);
    byId.set(s.id, prior ? { ...prior, ...s, builtin: prior.builtin } : { ...s });
  }
  for (const id of options.omit ?? []) byId.delete(id);
  const all = [...byId.values()];
  const assignable = all.filter((s) => (s.kind ?? "assigned") === "assigned");
  const derived = all.filter((s) => s.kind === "derived" && s.test);
  return {
    all,
    assignable,
    get: (id) => byId.get(id),
    assignedOf(thread) {
      if (!thread.status) return undefined;
      const known = byId.get(thread.status);
      if (known && (known.kind ?? "assigned") === "assigned") return known;
      return known ? undefined : { id: thread.status, label: thread.status, tone: "neutral" };
    },
    derivedFor(thread, ctx = {}) {
      const withNow = ctx.now == null ? { ...ctx, now: Date.now() } : ctx;
      const out: ThreadStatus[] = [];
      for (const s of derived) {
        try {
          if (s.test!(thread, withNow)) out.push(s);
        } catch {
          // A host's predicate that throws is "not this status", not a broken list.
        }
      }
      return out;
    },
  };
}

// ---- search, order, groups -------------------------------------------------------------------------------------

/** Lower-case, width-folded, so "ＡＢＣ" finds "abc" and a Chinese query is not case-sensitive about its Latin parts. */
export function foldForSearch(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

export type ThreadFilter = {
  /** Words that must all appear in the title. Empty matches everything. */
  query?: string;
  /**
   * `undefined`: the default list (threads in a `hidden` status are left out). A status id: only threads in it, hidden or not,
   * whether it is assigned or derived. Pass `"all"` to include hidden ones too.
   */
  status?: string;
  /** Replaces the title match, for a host with its own idea of a match (a body search it already ran). */
  match?: (thread: ThreadMeta, query: string) => boolean;
};

export function filterThreads(threads: readonly ThreadMeta[], statuses: ThreadStatusSet, filter: ThreadFilter = {}, ctx: ThreadStatusContext = {}): ThreadMeta[] {
  const query = foldForSearch((filter.query ?? "").trim());
  const words = query ? query.split(/\s+/) : [];
  const withNow = ctx.now == null ? { ...ctx, now: Date.now() } : ctx;
  const wanted = filter.status && filter.status !== "all" ? statuses.get(filter.status) : undefined;
  return threads.filter((t) => {
    if (filter.status === undefined) {
      const assigned = t.status ? statuses.get(t.status) : undefined;
      if (assigned?.hidden && (assigned.kind ?? "assigned") === "assigned") return false;
    } else if (filter.status !== "all") {
      if (!wanted) return false;
      const inIt = wanted.kind === "derived" ? safe(() => wanted.test?.(t, withNow) === true) : t.status === wanted.id;
      if (!inIt) return false;
    }
    if (!words.length) return true;
    if (filter.match) return filter.match(t, query);
    const title = foldForSearch(t.title ?? "");
    return words.every((w) => title.includes(w));
  });
}

function safe(fn: () => boolean): boolean {
  try {
    return fn();
  } catch {
    return false;
  }
}

export type ThreadSort = {
  by?: "updated" | "created" | "title";
  /** Default true: pinned threads first, most recently pinned on top. */
  pinnedFirst?: boolean;
};

export function sortThreads(threads: readonly ThreadMeta[], sort: ThreadSort = {}): ThreadMeta[] {
  const by = sort.by ?? "updated";
  const pinnedFirst = sort.pinnedFirst !== false;
  const key = (t: ThreadMeta) => (by === "created" ? t.createdAt : t.updatedAt);
  return [...threads].sort((a, b) => {
    if (pinnedFirst) {
      const pa = a.pinnedAt ?? 0;
      const pb = b.pinnedAt ?? 0;
      if (Boolean(pa) !== Boolean(pb)) return pa ? -1 : 1;
      if (pa && pb && pa !== pb) return pb - pa;
    }
    if (by === "title") {
      const c = (a.title ?? "").localeCompare(b.title ?? "");
      if (c) return c;
    }
    return key(b) - key(a) || (a.id < b.id ? -1 : 1);
  });
}

export type ThreadGroupId = "pinned" | "today" | "yesterday" | "week" | "month" | "older" | "none" | (string & {});

export type ThreadGroup = {
  /** `pinned`, a date bucket (`today` … `older`), a status id, `none` (no status) or `all` (ungrouped). */
  id: ThreadGroupId;
  kind: "pinned" | "date" | "status" | "all";
  items: ThreadMeta[];
};

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The date bucket of a moment, by the local calendar day. */
export function dateBucket(at: number, now: number): "today" | "yesterday" | "week" | "month" | "older" {
  const today = startOfDay(now);
  const day = 86_400_000;
  if (at >= today) return "today";
  if (at >= today - day) return "yesterday";
  if (at >= today - 7 * day) return "week";
  if (at >= today - 30 * day) return "month";
  return "older";
}

const DATE_ORDER = ["today", "yesterday", "week", "month", "older"] as const;

/**
 * Split an already filtered and sorted list. The pinned threads are always their own first group (unless `by` is
 * `"none"`, which keeps the list flat and in the order given). `"status"` groups by assigned status in registry order, with
 * the threads that have none last.
 */
export function groupThreads(threads: readonly ThreadMeta[], by: "none" | "date" | "status", statuses: ThreadStatusSet, now: number = Date.now()): ThreadGroup[] {
  if (by === "none") return threads.length ? [{ id: "all", kind: "all", items: [...threads] }] : [];
  const pinned = threads.filter((t) => t.pinnedAt != null);
  const rest = threads.filter((t) => t.pinnedAt == null);
  const groups: ThreadGroup[] = [];
  if (pinned.length) groups.push({ id: "pinned", kind: "pinned", items: pinned });
  if (by === "date") {
    for (const id of DATE_ORDER) {
      const items = rest.filter((t) => dateBucket(t.updatedAt, now) === id);
      if (items.length) groups.push({ id, kind: "date", items });
    }
    return groups;
  }
  const seen = new Set<string>();
  for (const s of statuses.assignable) {
    const items = rest.filter((t) => t.status === s.id);
    seen.add(s.id);
    if (items.length) groups.push({ id: s.id, kind: "status", items });
  }
  // A status the registry lost keeps its threads together, after the known ones, before the unlabelled.
  const orphans = [...new Set(rest.filter((t) => t.status && !seen.has(t.status)).map((t) => t.status!))];
  for (const id of orphans) groups.push({ id, kind: "status", items: rest.filter((t) => t.status === id) });
  const none = rest.filter((t) => !t.status);
  if (none.length) groups.push({ id: "none", kind: "status", items: none });
  return groups;
}
