// The server half of `createRestMemoryStore`, and a SQL-backed store to put behind it.
//
// `createMemoryHandler(store, { scope })` is a `Request → Response` function, like the proxy
// handler, so it drops into a Next.js route, a Hono route, a Worker or Bun.serve unchanged. Whose
// facts a request reads and writes is decided by `scope(req)` from the request's own session, never
// from anything the browser sends: the browser's `vars` are a hint at most.
//
//   GET    {basePath}          → MemoryEntry[]   newest first
//   PUT    {basePath}/{key}    ← { value, source? }        204
//   DELETE {basePath}/{key}                                  204
//   POST   {basePath}          ← { entries: MemoryEntry[] } 204   restore (undo, import)
//
// `createSqlMemoryStore({ query })` is a reference adapter for Postgres (and anything that speaks
// its dialect): it takes your driver's query function, so it adds no dependency. The schema it
// expects is `MEMORY_SQL_SCHEMA`.

import {
  isMemoryEntry,
  MEMORY_MAX_KEY_CHARS,
  MEMORY_MAX_VALUE_CHARS,
  type MemoryEntry,
  type MemoryEntrySource,
  type MemoryStore,
} from "@supersolutions/super-chat-core";

export type MemoryHandlerOptions = {
  /**
   * The `vars` every store call gets, from the request's session (`{ userId: session.user.id }`).
   * Return `false` (401) or a `Response` to refuse the request. Required: a memory API with no
   * notion of whose memory it is serves everyone's facts to anyone.
   */
  scope: (req: Request) => Record<string, unknown> | false | Response | Promise<Record<string, unknown> | false | Response>;
  /** Where the handler is mounted. Default `"/api/memory"`. */
  basePath?: string;
  /** Largest accepted body in bytes. Default 1 MiB (a restore of a full 500-fact store fits). */
  maxBodyBytes?: number;
  /** Most entries one restore may carry. Default 500. */
  maxRestoreEntries?: number;
  /** Called with whatever the store threw; the client gets a plain 500. */
  onError?: (error: unknown, op: "list" | "set" | "remove" | "restore") => void;
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fail = (message: string, status: number, headers?: Record<string, string>) =>
  new Response(JSON.stringify({ error: { message } }), { status, headers: { "content-type": "application/json", ...headers } });

/** Who may be named as a writer over the wire. `shared` is never a scope's own fact. */
const WRITABLE: readonly MemoryEntrySource[] = ["model", "user"];
const RESTORABLE: readonly MemoryEntrySource[] = ["model", "user", "seed"];

class TooLarge extends Error {}

async function readJson(req: Request, limit: number): Promise<unknown> {
  const declared = req.headers.get("content-length");
  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > limit) throw new TooLarge();
  const text = await req.text();
  if (new TextEncoder().encode(text).byteLength > limit) throw new TooLarge();
  return JSON.parse(text) as unknown;
}

const validKey = (key: string) => key.trim().length > 0 && key.length <= MEMORY_MAX_KEY_CHARS;
const validValue = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= MEMORY_MAX_VALUE_CHARS;

export function createMemoryHandler(store: MemoryStore, options: MemoryHandlerOptions): (req: Request) => Promise<Response> {
  if (typeof options?.scope !== "function") throw new TypeError("createMemoryHandler needs a `scope(req)` function.");
  const basePath = (options.basePath ?? "/api/memory").replace(/\/+$/, "");
  const maxBody = options.maxBodyBytes ?? 1024 * 1024;
  const maxRestore = options.maxRestoreEntries ?? 500;

  const guarded = async (op: "list" | "set" | "remove" | "restore", work: () => Promise<Response>): Promise<Response> => {
    try {
      return await work();
    } catch (e) {
      options.onError?.(e, op);
      return fail("Memory store failed.", 500);
    }
  };

  return async (req) => {
    const path = new URL(req.url).pathname.replace(/\/+$/, "");
    let key: string | undefined;
    if (path === basePath) key = undefined;
    else if (path.startsWith(`${basePath}/`) && !path.slice(basePath.length + 1).includes("/")) {
      try {
        key = decodeURIComponent(path.slice(basePath.length + 1));
      } catch {
        return fail("Malformed key.", 400);
      }
    } else return fail("Not found.", 404);

    const allowed = key === undefined ? "GET, POST" : "PUT, DELETE";
    const method = req.method.toUpperCase();
    if (!allowed.split(", ").includes(method)) return fail(`Method ${method} is not allowed here.`, 405, { allow: allowed });

    const vars = await options.scope(req);
    if (vars === false) return fail("Not authorized.", 401);
    if (vars instanceof Response) return vars;

    let body: unknown;
    if (method === "PUT" || method === "POST") {
      try {
        body = await readJson(req, maxBody);
      } catch (e) {
        return e instanceof TooLarge ? fail(`Request body exceeds ${maxBody} bytes.`, 413) : fail("Body must be JSON.", 400);
      }
    }

    if (method === "GET") return guarded("list", async () => json(await store.list(vars)));

    if (method === "POST") {
      const raw = (body as { entries?: unknown } | null)?.entries;
      if (!Array.isArray(raw)) return fail("Body must be { entries: MemoryEntry[] }.", 400);
      if (raw.length > maxRestore) return fail(`At most ${maxRestore} entries per restore.`, 413);
      const entries: MemoryEntry[] = [];
      for (const e of raw) {
        if (!isMemoryEntry(e) || !validKey(e.key) || !validValue(e.value)) return fail("Every entry needs a key, a value and an updatedAt within the limits.", 400);
        const source = e.source && RESTORABLE.includes(e.source) ? e.source : undefined;
        entries.push({ key: e.key, value: e.value, updatedAt: Math.min(e.updatedAt, Date.now()), ...(source ? { source } : {}) });
      }
      return guarded("restore", async () => {
        if (store.restore) await store.restore(entries, vars);
        else for (const e of [...entries].sort((a, b) => a.updatedAt - b.updatedAt)) await store.set(e.key, e.value, vars, e.source ? { source: e.source } : undefined);
        return new Response(null, { status: 204 });
      });
    }

    const k = key!;
    if (!validKey(k)) return fail(`A key is 1 to ${MEMORY_MAX_KEY_CHARS} characters.`, 400);
    if (method === "DELETE") return guarded("remove", async () => (await store.remove(k, vars), new Response(null, { status: 204 })));

    const { value, source } = (body ?? {}) as { value?: unknown; source?: unknown };
    if (!validValue(value)) return fail(`\`value\` is a non-empty string of at most ${MEMORY_MAX_VALUE_CHARS} characters.`, 400);
    const writer = typeof source === "string" && (WRITABLE as readonly string[]).includes(source) ? (source as MemoryEntrySource) : undefined;
    return guarded("set", async () => (await store.set(k, value, vars, writer ? { source: writer } : undefined), new Response(null, { status: 204 })));
  };
}

// ── SQL ─────────────────────────────────────────────────────────────────────

/** Your driver's query function: `(text, params) => pool.query(text, params)` for node-postgres. */
export type SqlQuery = (text: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

export type SqlMemoryStoreOptions = {
  query: SqlQuery;
  /** Table name (optionally schema-qualified). Default `"superchat_memory"`. */
  table?: string;
  /**
   * The scope column's value for a call's vars (`vars => vars.userId`). Nothing returned means no
   * scope: reads list nothing and writes throw, so a fact never lands in a scope nobody named.
   */
  scope: (vars: Record<string, unknown>) => string | undefined | null;
  /** Facts kept per scope before the oldest is evicted. Default 500. */
  maxEntries?: number;
};

/** The table `createSqlMemoryStore` reads and writes. Postgres; adjust types for other engines. */
export function memorySqlSchema(table = "superchat_memory"): string {
  const t = safeTable(table);
  const index = `${t.replace(/\./g, "_")}_recent`;
  return [
    `CREATE TABLE IF NOT EXISTS ${t} (`,
    "  scope      text   NOT NULL,",
    "  key        text   NOT NULL,",
    "  value      text   NOT NULL,",
    "  source     text,",
    "  updated_at bigint NOT NULL,",
    "  PRIMARY KEY (scope, key)",
    ");",
    `CREATE INDEX IF NOT EXISTS ${index} ON ${t} (scope, updated_at DESC);`,
  ].join("\n");
}

export const MEMORY_SQL_SCHEMA = memorySqlSchema();

function safeTable(table: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/.test(table)) throw new Error(`Not a safe table name: "${table}".`);
  return table;
}

const SOURCES: readonly string[] = ["model", "user", "seed", "shared"];

/** A `MemoryStore` over one SQL table, a row per fact, scoped by a column. */
export function createSqlMemoryStore(options: SqlMemoryStoreOptions): MemoryStore {
  const t = safeTable(options.table ?? "superchat_memory");
  const cap = Math.max(1, Math.floor(options.maxEntries ?? 500));
  const scopeOf = (vars?: Record<string, unknown>) => {
    const s = options.scope(vars ?? {});
    return typeof s === "string" && s ? s : undefined;
  };
  const need = (vars?: Record<string, unknown>) => {
    const s = scopeOf(vars);
    if (!s) throw new Error("No memory scope: the `scope` function returned nothing for these vars.");
    return s;
  };
  const upsert = `INSERT INTO ${t} (scope, key, value, source, updated_at) VALUES ($1, $2, $3, $4, $5)
ON CONFLICT (scope, key) DO UPDATE SET value = EXCLUDED.value, source = EXCLUDED.source, updated_at = EXCLUDED.updated_at`;
  const evict = `DELETE FROM ${t} WHERE scope = $1 AND key IN (SELECT key FROM ${t} WHERE scope = $1 ORDER BY updated_at DESC OFFSET $2)`;

  return {
    async list(vars) {
      const s = scopeOf(vars);
      if (!s) return [];
      const { rows } = await options.query(`SELECT key, value, source, updated_at FROM ${t} WHERE scope = $1 ORDER BY updated_at DESC LIMIT $2`, [s, cap]);
      return rows.map((r) => {
        const source = typeof r.source === "string" && SOURCES.includes(r.source) ? (r.source as MemoryEntrySource) : undefined;
        return { key: String(r.key), value: String(r.value), updatedAt: Number(r.updated_at), ...(source ? { source } : {}) };
      });
    },
    async set(key, value, vars, meta) {
      const s = need(vars);
      await options.query(upsert, [s, key, value, meta?.source ?? null, Date.now()]);
      await options.query(evict, [s, cap]);
    },
    async remove(key, vars) {
      await options.query(`DELETE FROM ${t} WHERE scope = $1 AND key = $2`, [need(vars), key]);
    },
    async restore(entries, vars) {
      const s = need(vars);
      for (const e of entries) {
        if (!isMemoryEntry(e)) continue;
        await options.query(upsert, [s, e.key, e.value, e.source ?? null, e.updatedAt]);
      }
      await options.query(evict, [s, cap]);
    },
  };
}
