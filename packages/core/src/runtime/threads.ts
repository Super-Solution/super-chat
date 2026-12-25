// Thread persistence.
//
// Snapshot-per-thread, not event sourcing: the client folds a finished run into
// messages at exactly one point, which makes "after that fold" a natural save
// point, and a snapshot needs no replay machinery to load. Hosts that want an
// event log can record `RunEvent`s through `reduceRunEvent` themselves — the
// seam exists; this module just doesn't require it.
//
// What is deliberately NOT persisted: compaction summaries and any other
// derived context. Context is derived, never accumulated — persisting it would
// freeze one turn's derivation into every later turn.
//
// Three implementations ship: memory, localStorage, and REST
// (`createRestThreadStore`) — the last one so "bring your own backend" is a
// config line rather than an exercise, and so the interface is proven against
// something that isn't synchronous key-value storage.

import { linkLinear } from "../content/branching.js";
import type { Message } from "../content/types.js";

export type ThreadMeta = {
  id: string;
  /** Derived at save time from the first user message; never model-generated. */
  title?: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  /**
   * A temporary chat the host chose to save (`AgentClient`'s `temporaryChat.persist`). A history
   * list can leave these out or mark them; by default temporary chats are not saved at all.
   */
  temporary?: true;
  /**
   * When it was pinned, as epoch ms; absent when it is not. The time (not a flag) is what orders the pinned group,
   * so two pins keep the order they were made in.
   */
  pinnedAt?: number;
  /**
   * The id of the status a person or the host gave it (see `createThreadStatuses`). Opaque to the store: an id
   * the registry does not know any more is kept, not cleared.
   */
  status?: string;
  /**
   * Read up to here, as epoch ms. The client moves it to `updatedAt` whenever it saves the thread it has open; a result
   * that lands in another thread (a background job) leaves it behind, which is what makes that thread read as unread.
   * Absent on threads saved before this field existed, which read as read.
   */
  readAt?: number;
  /** A person named the thread: the title is no longer re-derived from the first message on every save. */
  titleLocked?: true;
};

/** The metadata a person or a host can change without touching the messages. `null` clears a field. */
export type ThreadMetaPatch = {
  title?: string;
  pinnedAt?: number | null;
  status?: string | null;
  readAt?: number | null;
};

export const THREAD_SCHEMA_VERSION = 2 as const;

export type StoredThread = {
  version: typeof THREAD_SCHEMA_VERSION;
  meta: ThreadMeta;
  /** The full message TREE (flat, parentId pointers) — abandoned branches included. */
  messages: Message[];
  /** Leaf of the active branch. Absent → the last message (v1-era linearity). */
  headId?: string | null;
};

/**
 * v1 stored threads (linear, no parent pointers) migrate on read: the list is
 * linked into a chain and the head is the last message. Never thrown away —
 * a stored conversation outliving a schema bump is the whole point of the
 * version field.
 */
function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function mediaSourceReadable(source: unknown): boolean {
  if (!isObject(source)) return false;
  if (source.kind === "url") return typeof source.url === "string";
  if (source.kind === "base64") return typeof source.data === "string";
  if (source.kind === "providerFile") return typeof source.id === "string" && typeof source.provider === "string";
  return false;
}

/** Whether a stored part has the fields the client reads for its type (a text part has text, a call has an id and a name). */
function partReadable(p: unknown): boolean {
  if (!isObject(p) || typeof p.type !== "string") return false;
  switch (p.type) {
    case "text":
    case "reasoning":
      return typeof p.text === "string";
    case "image":
      return mediaSourceReadable(p.source) && (p.mediaType === undefined || typeof p.mediaType === "string");
    case "file":
      return mediaSourceReadable(p.source) && typeof p.mediaType === "string" && (p.filename === undefined || typeof p.filename === "string");
    case "audio":
      return mediaSourceReadable(p.source) && typeof p.mediaType === "string" && (p.transcript === undefined || typeof p.transcript === "string");
    case "tool-call":
    case "tool-result":
      return typeof p.callId === "string" && typeof p.name === "string";
    case "artifact":
      return typeof p.id === "string" && typeof p.kind === "string";
    default:
      return true; // a part type from a newer build: kept as it is, renderers show unknown types as JSON
  }
}

/**
 * A stored thread is data from outside the process (another tab, an older build, a hand edit). Keep what has the shape the client
 * reads (an id, a role, parts that are objects with a type and the fields that type needs) and drop the rest, so one bad entry costs that message and not the
 * thread's opening.
 */
function wellFormed(messages: readonly unknown[]): Message[] {
  const out: Message[] = [];
  for (const raw of messages) {
    const m = raw as Partial<Message> | null;
    if (!m || typeof m !== "object" || typeof m.id !== "string" || typeof m.role !== "string" || !Array.isArray(m.parts)) continue;
    const parts = m.parts.filter(partReadable);
    const parentOk = m.parentId === undefined || m.parentId === null || typeof m.parentId === "string";
    out.push(parts.length === m.parts.length && parentOk ? (m as Message) : ({ ...m, parts, ...(parentOk ? {} : { parentId: null }) } as Message));
  }
  return out;
}

function migrate(parsed: { version?: number; meta?: ThreadMeta; messages?: Message[]; headId?: string | null }): StoredThread | undefined {
  if (!parsed || !Array.isArray(parsed.messages) || !parsed.meta || typeof parsed.meta.id !== "string") return undefined;
  if (parsed.version === THREAD_SCHEMA_VERSION) {
    const messages = wellFormed(parsed.messages);
    // A head that is not in the thread (an edited or half-written record) falls back to the last message, as v1 did.
    const headKnown = typeof parsed.headId === "string" && messages.some((m) => m.id === parsed.headId);
    return { ...(parsed as StoredThread), messages, headId: parsed.headId === null ? null : headKnown ? parsed.headId : (messages.at(-1)?.id ?? null) };
  }
  if (parsed.version === 1) {
    const messages = linkLinear(wellFormed(parsed.messages));
    return {
      version: THREAD_SCHEMA_VERSION,
      meta: parsed.meta,
      messages,
      headId: messages.at(-1)?.id ?? null,
    };
  }
  return undefined; // a FUTURE version reads as absent, never a crash
}

export type ThreadStore = {
  /** Metadata only — a thread picker must not load every message ever sent. */
  list(): Promise<ThreadMeta[]>;
  load(id: string): Promise<StoredThread | undefined>;
  save(thread: StoredThread): Promise<void>;
  remove(id: string): Promise<void>;
  /**
   * Change metadata without loading or rewriting the messages. Optional: without it `updateThreadMeta` loads the thread
   * and saves it back, which is correct and costs a round trip per message list. Resolves to the new meta, or
   * `undefined` when there is no such thread.
   */
  updateMeta?(id: string, patch: ThreadMetaPatch): Promise<ThreadMeta | undefined>;
};

/** Apply a patch to a meta. A blank title is ignored; setting a title locks it against re-deriving. */
export function applyMetaPatch(meta: ThreadMeta, patch: ThreadMetaPatch): ThreadMeta {
  const next: ThreadMeta = { ...meta };
  if (typeof patch.title === "string") {
    const title = patch.title.trim().slice(0, 200);
    if (title) {
      next.title = title;
      next.titleLocked = true;
    }
  }
  if (patch.pinnedAt === null) delete next.pinnedAt;
  else if (typeof patch.pinnedAt === "number") next.pinnedAt = patch.pinnedAt;
  if (patch.status === null || patch.status === "") delete next.status;
  else if (typeof patch.status === "string") next.status = patch.status;
  if (patch.readAt === null) delete next.readAt;
  else if (typeof patch.readAt === "number") next.readAt = patch.readAt;
  return next;
}

/**
 * Change a thread's metadata through whatever the store offers: its own `updateMeta`, or load and save. Never throws
 * for a missing thread (resolves `undefined`). Does not touch `updatedAt`: pinning a thread does not make it the newest.
 */
export async function updateThreadMeta(store: ThreadStore, id: string, patch: ThreadMetaPatch): Promise<ThreadMeta | undefined> {
  if (store.updateMeta) return store.updateMeta(id, patch);
  const stored = await store.load(id);
  if (!stored) return undefined;
  const meta = applyMetaPatch(stored.meta, patch);
  await store.save({ ...stored, meta });
  return meta;
}

const TITLE_MAX = 64;

function deriveTitle(messages: readonly Message[]): string | undefined {
  for (const m of messages) {
    if (m.role !== "user") continue;
    for (const p of m.parts) {
      if (p.type === "text" && p.text.trim()) {
        const line = p.text.trim().split("\n", 1)[0]!;
        return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
      }
    }
  }
  return undefined;
}

/**
 * Deep-clone through JSON, per message.
 *
 * Tool inputs/outputs and artifact data are `unknown` — a host's execute can
 * return a Date, a Map, or something circular. The round-trip normalizes what
 * JSON can carry and a per-message fallback replaces what it can't, because
 * persistence must never take down a run.
 */
function safeCloneMessages(messages: readonly Message[]): Message[] {
  try {
    return JSON.parse(JSON.stringify(messages)) as Message[];
  } catch {
    return messages.map((m) => {
      try {
        return JSON.parse(JSON.stringify(m)) as Message;
      } catch {
        return {
          id: m.id,
          role: m.role,
          parts: [{ type: "text", text: "[unserializable message dropped]" }],
          ...(m.createdAt != null ? { createdAt: m.createdAt } : {}),
        };
      }
    });
  }
}

/** Build a JSON-safe snapshot: safe-clone, derive title, stamp meta. */
export function threadSnapshot(
  id: string,
  messages: readonly Message[],
  prior?: ThreadMeta,
  headId?: string | null,
  options: { read?: boolean } = {},
): StoredThread {
  const cloned = safeCloneMessages(messages);
  // A name a person chose outlives every later save; otherwise the title follows the first user message.
  const title = prior?.titleLocked && prior.title ? prior.title : (deriveTitle(cloned) ?? prior?.title);
  const now = Date.now();
  // Saving the thread that is open means it has been seen. A save for another thread (a job result) must not: the
  // old `updatedAt` becomes the read mark, so the new one is ahead of it.
  const readAt = options.read ? now : (prior?.readAt ?? prior?.updatedAt);
  return {
    version: THREAD_SCHEMA_VERSION,
    meta: {
      id,
      ...(title ? { title } : {}),
      createdAt: prior?.createdAt ?? now,
      updatedAt: now,
      messageCount: cloned.length,
      ...(prior?.pinnedAt != null ? { pinnedAt: prior.pinnedAt } : {}),
      ...(prior?.status ? { status: prior.status } : {}),
      ...(prior?.titleLocked && prior.title ? { titleLocked: true as const } : {}),
      ...(readAt != null ? { readAt } : {}),
    },
    messages: cloned,
    headId: headId !== undefined ? headId : (cloned.at(-1)?.id ?? null),
  };
}

export function createMemoryThreadStore(): ThreadStore {
  const threads = new Map<string, StoredThread>();
  return {
    async list() {
      return [...threads.values()].map((t) => t.meta).sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async load(id) {
      const t = threads.get(id);
      return t ? migrate(t) : undefined;
    },
    async save(thread) {
      threads.set(thread.meta.id, thread);
    },
    async remove(id) {
      threads.delete(id);
    },
    async updateMeta(id, patch) {
      const t = threads.get(id);
      if (!t) return undefined;
      const meta = applyMetaPatch(t.meta, patch);
      threads.set(id, { ...t, meta });
      return meta;
    },
  };
}

/**
 * localStorage-backed store, key per thread: `{prefix}:index` holds the meta
 * list, `{prefix}:{id}` holds one thread. One growing thread must not rewrite
 * every other thread on each save (the job store's single-blob layout is fine
 * for handles; it is wrong for conversations).
 *
 * Every read is defensive — a corrupted entry reads as absent, never a throw.
 * A version other than the current one also reads as absent: v2 migrates
 * deliberately, it does not crash v1 readers.
 */
export function createLocalThreadStore(prefix = "superchat:threads"): ThreadStore {
  const indexKey = `${prefix}:index`;
  const threadKey = (id: string) => `${prefix}:${id}`;

  const readIndex = (): ThreadMeta[] => {
    try {
      const raw = globalThis.localStorage?.getItem(indexKey) ?? null;
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? (parsed as ThreadMeta[]).filter((m) => typeof m?.id === "string") : [];
    } catch {
      return [];
    }
  };
  const writeIndex = (metas: ThreadMeta[]): void => {
    try {
      globalThis.localStorage?.setItem(indexKey, JSON.stringify(metas));
    } catch {
      // Quota or private mode — the thread entries themselves may still exist;
      // a stale index degrades to an incomplete picker, not a crash.
    }
  };

  return {
    async list() {
      return readIndex().sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async load(id) {
      try {
        const raw = globalThis.localStorage?.getItem(threadKey(id)) ?? null;
        if (!raw) return undefined;
        return migrate(JSON.parse(raw) as StoredThread);
      } catch {
        return undefined;
      }
    },

    async save(thread) {
      const store = globalThis.localStorage;
      if (!store) return;
      const key = threadKey(thread.meta.id);
      let payload = thread;
      try {
        store.setItem(key, JSON.stringify(payload));
      } catch {
        // Quota. Shed the heaviest cargo — artifact payloads (card specs,
        // chart data) — and mark them expired so the UI says "this result
        // expired, ask again" instead of rendering an empty shell. One retry;
        // if that also fails, the previous snapshot stays.
        payload = { ...thread, messages: expireArtifacts(thread.messages) };
        try {
          store.setItem(key, JSON.stringify(payload));
        } catch {
          return;
        }
      }
      const index = readIndex().filter((m) => m.id !== thread.meta.id);
      index.push(payload.meta);
      writeIndex(index);
    },

    async remove(id) {
      try {
        globalThis.localStorage?.removeItem(threadKey(id));
      } catch {
        // removeItem does not throw for quota; being defensive costs nothing.
      }
      writeIndex(readIndex().filter((m) => m.id !== id));
    },

    async updateMeta(id, patch) {
      const store = globalThis.localStorage;
      if (!store) return undefined;
      let stored: StoredThread | undefined;
      try {
        const raw = store.getItem(threadKey(id));
        stored = raw ? migrate(JSON.parse(raw) as StoredThread) : undefined;
      } catch {
        stored = undefined;
      }
      if (!stored) return undefined;
      const meta = applyMetaPatch(stored.meta, patch);
      try {
        store.setItem(threadKey(id), JSON.stringify({ ...stored, meta }));
      } catch {
        return undefined; // quota: the previous meta stays
      }
      writeIndex(readIndex().map((m) => (m.id === id ? meta : m)));
      return meta;
    },
  };
}

export type RestThreadStoreConfig = {
  /** Base path of your thread API, e.g. "/api/threads". */
  url: string;
  /** Extra headers (auth, CSRF). A function is called per request. */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  credentials?: RequestCredentials;
  fetchImpl?: typeof fetch;
  /**
   * Your API also answers `PATCH {url}/{id}` with a `ThreadMetaPatch` body and the new `ThreadMeta` (200; 404 for no such
   * thread). With it, pinning, renaming and setting a status move a few bytes instead of the whole thread. Off by default:
   * a backend built for the four calls below does not know the fifth, so without this flag a change is a load and a save.
   */
  metaPatch?: boolean;
  /**
   * Called when a request fails. Default: swallow. Persistence is
   * fire-and-forget at the call site, so a thrown error would surface as an
   * unhandled rejection rather than anything a user can act on — but a host
   * that wants telemetry needs the hook.
   */
  onError?: (error: unknown, op: "list" | "load" | "save" | "remove" | "patch") => void;
};

/**
 * REST-backed store — the "bring your own backend" implementation.
 *
 * The wire contract, four calls:
 *   GET    {url}          → ThreadMeta[]
 *   GET    {url}/{id}     → StoredThread (404 = absent, not an error)
 *   PUT    {url}/{id}     ← StoredThread
 *   DELETE {url}/{id}
 *
 * and, only with `metaPatch: true`, a fifth: `PATCH {url}/{id}` ← ThreadMetaPatch → ThreadMeta.
 *
 * Reads stay defensive in the same way the localStorage store is: a failed or
 * malformed response degrades to "not found" / "empty list" rather than
 * throwing into a render or a run. Records still go through `migrate`, so a
 * server that stored v1 payloads keeps working.
 */
export function createRestThreadStore(config: RestThreadStoreConfig): ThreadStore {
  const doFetch = config.fetchImpl ?? globalThis.fetch;
  const base = config.url.replace(/\/$/, "");
  const path = (id: string) => `${base}/${encodeURIComponent(id)}`;

  const headers = async (): Promise<Record<string, string>> =>
    typeof config.headers === "function" ? await config.headers() : (config.headers ?? {});

  const request = async (input: string, init: RequestInit, op: "list" | "load" | "save" | "remove" | "patch"): Promise<Response | undefined> => {
    try {
      const res = await doFetch(input, {
        ...init,
        headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...(await headers()), ...init.headers },
        credentials: config.credentials ?? "same-origin",
      });
      // 404 on load or patch is a legitimate "no such thread", not a failure.
      if (!res.ok && !((op === "load" || op === "patch") && res.status === 404)) {
        config.onError?.(new Error(`Thread store ${op} failed: ${res.status}`), op);
        return undefined;
      }
      return res;
    } catch (e) {
      config.onError?.(e, op);
      return undefined;
    }
  };

  return {
    async list() {
      const res = await request(base, { method: "GET" }, "list");
      if (!res) return [];
      try {
        const parsed = (await res.json()) as unknown;
        return Array.isArray(parsed)
          ? (parsed as ThreadMeta[]).filter((m) => typeof m?.id === "string").sort((a, b) => b.updatedAt - a.updatedAt)
          : [];
      } catch (e) {
        config.onError?.(e, "list");
        return [];
      }
    },

    async load(id) {
      const res = await request(path(id), { method: "GET" }, "load");
      if (!res || res.status === 404) return undefined;
      try {
        return migrate((await res.json()) as StoredThread);
      } catch (e) {
        config.onError?.(e, "load");
        return undefined;
      }
    },

    async save(thread) {
      await request(path(thread.meta.id), { method: "PUT", body: JSON.stringify(thread) }, "save");
    },

    async remove(id) {
      await request(path(id), { method: "DELETE" }, "remove");
    },

    ...(config.metaPatch
      ? {
          async updateMeta(id: string, patch: ThreadMetaPatch): Promise<ThreadMeta | undefined> {
            const res = await request(path(id), { method: "PATCH", body: JSON.stringify(patch) }, "patch");
            if (!res || res.status === 404) return undefined;
            try {
              const meta = (await res.json()) as ThreadMeta;
              return typeof meta?.id === "string" ? meta : undefined;
            } catch {
              return undefined; // 204 or a body that is not a meta: the change was made, the new meta is not known
            }
          },
        }
      : {}),
  };
}

/** Replace every artifact part's data with an expired stub. */
function expireArtifacts(messages: readonly Message[]): Message[] {
  return messages.map((m) => ({
    ...m,
    parts: m.parts.map((p) =>
      p.type === "artifact"
        ? { ...p, data: { kind: (p.data as { kind?: string } | null)?.kind ?? p.kind, expired: true } }
        : p,
    ),
  }));
}
