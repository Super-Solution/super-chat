// Memory as a file: back it up, move it between devices or stores, let a person take theirs with them.
//
// A snapshot is plain JSON with a format tag and a version, so a reader can refuse what it does not
// understand instead of guessing. Facts keep their `updatedAt` and `source` when the store can
// `restore`; a store without `restore` gets them through `set`, oldest first (same order, today's
// time). Shared facts (see `scopedMemoryStore`) belong to nobody's scope and are never exported or
// imported.

import { MEMORY_MAX_KEY_CHARS, MEMORY_MAX_VALUE_CHARS, isMemoryEntry, type MemoryEntry, type MemoryStore } from "./memory.js";

export const MEMORY_SNAPSHOT_FORMAT = "superchat.memory";
export const MEMORY_SNAPSHOT_VERSION = 1;

export type MemorySnapshot = {
  format: typeof MEMORY_SNAPSHOT_FORMAT;
  version: typeof MEMORY_SNAPSHOT_VERSION;
  /** Milliseconds since the epoch. */
  exportedAt: number;
  /** Newest first. */
  entries: MemoryEntry[];
};

export type ImportMemoryOptions = {
  /**
   * `merge` (default): a fact is written when the store does not have its key, or has an older one;
   * a newer fact already in the store is kept. `replace`: the store's facts (in this scope) are
   * removed first, and the snapshot's are written.
   */
  mode?: "merge" | "replace";
  /** The scope to read and write, as the agent passes it. */
  vars?: Record<string, unknown>;
};

export type ImportMemoryResult = {
  /** Facts written. */
  written: number;
  /** Snapshot facts not written: malformed, too long, shared, or older than the store's (merge). */
  skipped: number;
  /** Facts removed first (replace). */
  removed: number;
};

/** The store's facts in this scope, as a JSON-serializable snapshot. */
export async function exportMemory(store: MemoryStore, vars?: Record<string, unknown>): Promise<MemorySnapshot> {
  const entries = (await store.list(vars))
    .filter((e) => e.source !== "shared")
    .map((e) => (e.source ? { key: e.key, value: e.value, updatedAt: e.updatedAt, source: e.source } : { key: e.key, value: e.value, updatedAt: e.updatedAt }));
  return { format: MEMORY_SNAPSHOT_FORMAT, version: MEMORY_SNAPSHOT_VERSION, exportedAt: Date.now(), entries };
}

/** Is this something `importMemory` can read? (A JSON string is parsed first.) */
export function isMemorySnapshot(value: unknown): value is MemorySnapshot {
  const v = value as Partial<MemorySnapshot> | null;
  return typeof v === "object" && v !== null && v.format === MEMORY_SNAPSHOT_FORMAT && v.version === MEMORY_SNAPSHOT_VERSION && Array.isArray(v.entries);
}

const usable = (e: unknown): e is MemoryEntry =>
  isMemoryEntry(e) &&
  e.source !== "shared" &&
  e.key.trim() !== "" && e.key.length <= MEMORY_MAX_KEY_CHARS &&
  e.value.trim() !== "" && e.value.length <= MEMORY_MAX_VALUE_CHARS;

/**
 * Write a snapshot (or its JSON text) into a store. Throws a `TypeError` for anything that is not a
 * snapshot of a version this reads, before touching the store.
 */
export async function importMemory(store: MemoryStore, snapshot: MemorySnapshot | string | unknown, opts: ImportMemoryOptions = {}): Promise<ImportMemoryResult> {
  const data: unknown = typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot;
  if (!isMemorySnapshot(data)) {
    const v = data as { format?: unknown; version?: unknown } | null;
    if (v && typeof v === "object" && v.format === MEMORY_SNAPSHOT_FORMAT) throw new TypeError(`Unsupported memory snapshot version: ${String(v.version)}.`);
    throw new TypeError("Not a Super Chat memory snapshot.");
  }
  const { vars } = opts;
  const mode = opts.mode ?? "merge";

  // One fact per key: the newest the snapshot has.
  const incoming = new Map<string, MemoryEntry>();
  let skipped = 0;
  for (const e of data.entries) {
    if (!usable(e)) {
      skipped += 1;
      continue;
    }
    const seen = incoming.get(e.key);
    if (seen) skipped += 1;
    if (!seen || seen.updatedAt < e.updatedAt) {
      incoming.set(e.key, e.source ? { key: e.key, value: e.value, updatedAt: e.updatedAt, source: e.source } : { key: e.key, value: e.value, updatedAt: e.updatedAt });
    }
  }

  const current = (await store.list(vars)).filter((e) => e.source !== "shared");
  let removed = 0;
  let toWrite: MemoryEntry[];
  if (mode === "replace") {
    for (const e of current) {
      await store.remove(e.key, vars);
      removed += 1;
    }
    toWrite = [...incoming.values()];
  } else {
    const have = new Map(current.map((e) => [e.key, e]));
    toWrite = [];
    for (const e of incoming.values()) {
      const existing = have.get(e.key);
      if (existing && existing.updatedAt >= e.updatedAt) skipped += 1;
      else toWrite.push(e);
    }
  }

  if (toWrite.length) {
    if (store.restore) await store.restore(toWrite, vars);
    else for (const e of [...toWrite].sort((a, b) => a.updatedAt - b.updatedAt)) await store.set(e.key, e.value, vars, e.source ? { source: e.source } : undefined);
  }
  return { written: toWrite.length, skipped, removed };
}
