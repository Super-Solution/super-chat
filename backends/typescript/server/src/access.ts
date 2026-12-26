// Personal access tokens: how a person lets their own agent in through an app's MCP door.
//
// `createAccessTokens({ store })` issues, lists and revokes tokens and verifies the one a request
// carries. Only a SHA-256 of a token is ever stored; the token itself is returned once, by `issue`.
// Its `authenticate` drops into `createMcpServer`, so every call then runs as that person
// (`subject` and `vars`), rate-limited and reported to `onCall`.
//
//   const tokens = createAccessTokens({ store: createSqlAccessTokenStore({ query }) });
//   const mcp = createMcpServer({ actions, presets, authenticate: tokens.authenticate });
//
// A token is its own credential, for the door you put it on: do not accept it as a web session.

import { readBounded, BodyTooLarge } from "./handler.js";
import type { SqlQuery } from "./memory.js";

/** Who a request is: what an `authenticate` returns to run calls as a person. */
export type AccessIdentity = {
  /** A stable id for the person (or service account). Rate limits and the call log are keyed on it. */
  subject: string;
  /** Merged into every call's `ctx.vars` (under `authorize`'s own `vars`). */
  vars?: Record<string, unknown>;
  /** The token that was used, when one was. */
  tokenId?: string;
};

export type AccessTokenRecord = {
  id: string;
  subject: string;
  name: string;
  /** SHA-256 of the token, hex. */
  hash: string;
  /** The token's last four characters, to tell two apart in a list. */
  hint: string;
  createdAt: number;
  expiresAt: number;
  lastUsedAt?: number;
  revokedAt?: number;
};

/** What a person may see of their token: everything but the hash. */
export type AccessTokenView = Omit<AccessTokenRecord, "hash" | "subject" | "revokedAt">;

export type AccessTokenStore = {
  add(record: AccessTokenRecord): Promise<void>;
  findByHash(hash: string): Promise<AccessTokenRecord | undefined>;
  /** A person's tokens that are not revoked, newest first. */
  list(subject: string): Promise<AccessTokenRecord[]>;
  /** False when `id` is not a live token of `subject`. */
  revoke(subject: string, id: string, at: number): Promise<boolean>;
  /** Optional: remember when a token was last used. */
  touch?(id: string, at: number): Promise<void>;
};

export type AccessTokensOptions = {
  store: AccessTokenStore;
  /** What every token starts with, so a leaked one can be recognised. Default "sct_". */
  prefix?: string;
  /** Life of a token that asks for none. Default 90 days. */
  defaultDays?: number;
  /** Longest life a token may ask for. Default 365 days. */
  maxDays?: number;
  /** Live tokens one person may hold. Default 20. */
  maxPerSubject?: number;
  /** `ctx.vars` for a person's calls. Default `{ userId: subject }`. Return nothing to refuse the token (a disabled account). */
  vars?: (subject: string) => Record<string, unknown> | undefined | null | Promise<Record<string, unknown> | undefined | null>;
  now?: () => number;
};

export type AccessTokens = {
  issue(subject: string, options: { name: string; days?: number }): Promise<{ token: string; record: AccessTokenView }>;
  list(subject: string): Promise<AccessTokenView[]>;
  revoke(subject: string, id: string): Promise<boolean>;
  /** The identity behind a token, or undefined when it is unknown, expired or revoked. */
  verify(token: string): Promise<AccessIdentity | undefined>;
  /** For `createMcpServer({ authenticate })`: reads `Authorization: Bearer <token>`. */
  authenticate(request: Request): Promise<AccessIdentity | false>;
};

/** A request the caller can fix: a bad name or life, or too many tokens. */
export class AccessTokenError extends Error {
  constructor(
    message: string,
    readonly code: "invalid_name" | "invalid_days" | "too_many",
  ) {
    super(message);
    this.name = "AccessTokenError";
  }
}

const DAY_MS = 86_400_000;
const MAX_NAME_CHARS = 100;
/** A token is used on every call; its `lastUsedAt` does not need to be written on every call. */
const TOUCH_EVERY_MS = 60_000;

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

async function sha256(text: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));
}

const view = ({ hash: _hash, subject: _subject, revokedAt: _revokedAt, ...rest }: AccessTokenRecord): AccessTokenView => rest;

export function createAccessTokens(options: AccessTokensOptions): AccessTokens {
  const { store } = options;
  const prefix = options.prefix ?? "sct_";
  const defaultDays = options.defaultDays ?? 90;
  const maxDays = options.maxDays ?? 365;
  const cap = options.maxPerSubject ?? 20;
  const now = options.now ?? Date.now;
  const varsOf = options.vars ?? ((subject: string) => ({ userId: subject }));
  const live = (r: AccessTokenRecord) => r.revokedAt === undefined && r.expiresAt > now();

  async function verify(token: string): Promise<AccessIdentity | undefined> {
    // The prefix check keeps a session cookie or another service's key out of the store lookup.
    if (!token.startsWith(prefix) || token.length > 200) return undefined;
    const record = await store.findByHash(await sha256(token));
    if (!record || !live(record)) return undefined;
    const vars = await varsOf(record.subject);
    if (!vars) return undefined;
    const at = now();
    if (store.touch && at - (record.lastUsedAt ?? 0) >= TOUCH_EVERY_MS) await store.touch(record.id, at);
    return { subject: record.subject, vars, tokenId: record.id };
  }

  return {
    async issue(subject, { name, days = defaultDays }) {
      if (!subject) throw new TypeError("issue needs the person's `subject`.");
      const label = typeof name === "string" ? name.trim() : "";
      if (!label || label.length > MAX_NAME_CHARS) throw new AccessTokenError(`A token's name is 1 to ${MAX_NAME_CHARS} characters.`, "invalid_name");
      if (!Number.isInteger(days) || days < 1 || days > maxDays) throw new AccessTokenError(`A token lives 1 to ${maxDays} whole days.`, "invalid_days");
      // Checked, then added: two issues at once may pass the cap by one. It bounds clutter, not access.
      if ((await store.list(subject)).filter(live).length >= cap) throw new AccessTokenError(`There are already ${cap} live tokens: revoke one first.`, "too_many");
      const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
      const token = `${prefix}${secret}`;
      const createdAt = now();
      const record: AccessTokenRecord = {
        id: `tok_${crypto.randomUUID()}`,
        subject,
        name: label,
        hash: await sha256(token),
        hint: token.slice(-4),
        createdAt,
        expiresAt: createdAt + days * DAY_MS,
      };
      await store.add(record);
      return { token, record: view(record) };
    },
    async list(subject) {
      return (await store.list(subject)).filter(live).map(view);
    },
    revoke: (subject, id) => store.revoke(subject, id, now()),
    verify,
    async authenticate(request) {
      const header = request.headers.get("authorization") ?? "";
      const token = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header)?.[1];
      return (token && (await verify(token))) || false;
    },
  };
}

export type AccessTokenHandlerOptions = {
  /** The signed-in person, from your web session (not from a token). `false` (401) or a `Response` refuses. */
  subject: (req: Request) => string | false | Response | Promise<string | false | Response>;
  /** Where the handler is mounted. Default `"/api/tokens"`. */
  basePath?: string;
};

/**
 * The account page's routes: `GET {basePath}` lists, `POST {basePath}` with `{ name, days? }` issues
 * (201, the token is in the reply and nowhere else), `DELETE {basePath}/{id}` revokes. A body must be
 * `application/json`, so another site's form cannot mint a token with the person's cookie.
 */
export function createAccessTokenHandler(tokens: AccessTokens, options: AccessTokenHandlerOptions): (req: Request) => Promise<Response> {
  if (typeof options?.subject !== "function") throw new TypeError("createAccessTokenHandler needs a `subject(req)` function.");
  const basePath = (options.basePath ?? "/api/tokens").replace(/\/+$/, "");
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
  const fail = (message: string, status: number, headers?: Record<string, string>) => json({ error: { message } }, status, headers);

  return async (req) => {
    const path = new URL(req.url).pathname.replace(/\/+$/, "");
    const id = path.startsWith(`${basePath}/`) ? path.slice(basePath.length + 1) : undefined;
    if (path !== basePath && (id === undefined || id.includes("/"))) return fail("Not found.", 404);
    const allowed = id === undefined ? "GET, POST" : "DELETE";
    const method = req.method.toUpperCase();
    if (!allowed.split(", ").includes(method)) return fail(`Method ${method} is not allowed here.`, 405, { allow: allowed });

    const subject = await options.subject(req);
    if (subject instanceof Response) return subject;
    if (!subject) return fail("Not authorized.", 401);

    if (method === "GET") return json(await tokens.list(subject));
    if (method === "DELETE") return (await tokens.revoke(subject, id!)) ? new Response(null, { status: 204 }) : fail("Not found.", 404);

    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return fail("Send application/json.", 415);
    let body: { name?: unknown; days?: unknown };
    try {
      body = (JSON.parse(await readBounded(req, 4096)) ?? {}) as { name?: unknown; days?: unknown };
    } catch (e) {
      return e instanceof BodyTooLarge ? fail("Request body is too large.", 413) : fail("Body must be JSON.", 400);
    }
    try {
      const issued = await tokens.issue(subject, {
        name: typeof body.name === "string" ? body.name : "",
        ...(body.days === undefined ? {} : { days: typeof body.days === "number" ? body.days : Number.NaN }),
      });
      return json(issued, 201);
    } catch (e) {
      if (e instanceof AccessTokenError) return json({ error: { message: e.message, code: e.code } }, e.code === "too_many" ? 409 : 400);
      throw e;
    }
  };
}

export function createMemoryAccessTokenStore(): AccessTokenStore {
  const records = new Map<string, AccessTokenRecord>();
  return {
    async add(record) {
      records.set(record.id, { ...record });
    },
    async findByHash(hash) {
      const found = [...records.values()].find((r) => r.hash === hash);
      return found && { ...found };
    },
    async list(subject) {
      return [...records.values()]
        .filter((r) => r.subject === subject && r.revokedAt === undefined)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((r) => ({ ...r }));
    },
    async revoke(subject, id, at) {
      const record = records.get(id);
      if (!record || record.subject !== subject || record.revokedAt !== undefined) return false;
      record.revokedAt = at;
      return true;
    },
    async touch(id, at) {
      const record = records.get(id);
      if (record) record.lastUsedAt = at;
    },
  };
}

// ── SQL ─────────────────────────────────────────────────────────────────────

/** The table `createSqlAccessTokenStore` reads and writes. Postgres; adjust types for other engines. */
export function accessTokenSqlSchema(table = "superchat_access_tokens"): string {
  const t = safeTable(table);
  const index = `${t.replace(/\./g, "_")}_owner`;
  return [
    `CREATE TABLE IF NOT EXISTS ${t} (`,
    "  id           text   PRIMARY KEY,",
    "  subject      text   NOT NULL,",
    "  name         text   NOT NULL,",
    "  hash         text   NOT NULL UNIQUE,",
    "  hint         text   NOT NULL,",
    "  created_at   bigint NOT NULL,",
    "  expires_at   bigint NOT NULL,",
    "  last_used_at bigint,",
    "  revoked_at   bigint",
    ");",
    `CREATE INDEX IF NOT EXISTS ${index} ON ${t} (subject, created_at DESC);`,
  ].join("\n");
}

function safeTable(table: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/.test(table)) throw new Error(`Not a safe table name: "${table}".`);
  return table;
}

/** An `AccessTokenStore` over one SQL table, through your driver's query function. */
export function createSqlAccessTokenStore(options: { query: SqlQuery; table?: string }): AccessTokenStore {
  const t = safeTable(options.table ?? "superchat_access_tokens");
  const columns = "id, subject, name, hash, hint, created_at, expires_at, last_used_at, revoked_at";
  const record = (r: Record<string, unknown>): AccessTokenRecord => ({
    id: String(r.id),
    subject: String(r.subject),
    name: String(r.name),
    hash: String(r.hash),
    hint: String(r.hint),
    createdAt: Number(r.created_at),
    expiresAt: Number(r.expires_at),
    ...(r.last_used_at == null ? {} : { lastUsedAt: Number(r.last_used_at) }),
    ...(r.revoked_at == null ? {} : { revokedAt: Number(r.revoked_at) }),
  });
  return {
    async add(r) {
      await options.query(`INSERT INTO ${t} (id, subject, name, hash, hint, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
        r.id,
        r.subject,
        r.name,
        r.hash,
        r.hint,
        r.createdAt,
        r.expiresAt,
      ]);
    },
    async findByHash(hash) {
      const { rows } = await options.query(`SELECT ${columns} FROM ${t} WHERE hash = $1`, [hash]);
      return rows[0] ? record(rows[0]) : undefined;
    },
    async list(subject) {
      const { rows } = await options.query(`SELECT ${columns} FROM ${t} WHERE subject = $1 AND revoked_at IS NULL ORDER BY created_at DESC`, [subject]);
      return rows.map(record);
    },
    async revoke(subject, id, at) {
      const { rows } = await options.query(`UPDATE ${t} SET revoked_at = $3 WHERE id = $2 AND subject = $1 AND revoked_at IS NULL RETURNING id`, [subject, id, at]);
      return rows.length > 0;
    },
    async touch(id, at) {
      await options.query(`UPDATE ${t} SET last_used_at = $2 WHERE id = $1`, [id, at]);
    },
  };
}
