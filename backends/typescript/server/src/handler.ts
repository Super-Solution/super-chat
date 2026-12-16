// The BFF half of ProxyTransport. Framework-agnostic: it takes a `Request` and
// returns a `Response`, so it drops into a Next.js route handler, a Hono route,
// a Cloudflare Worker, or Bun.serve unchanged.
//
// Security posture, stated plainly: this handler holds your provider key and
// forwards client-supplied paths. Without an allowlist that is an open relay —
// anyone who can reach your route can spend your key on any endpoint. So:
//   • providers must be registered explicitly, with their key and base URL;
//   • every path is matched against a per-provider allowlist of patterns;
//   • the client can never set Authorization (we drop inbound auth headers);
//   • `authorize` gets the raw Request so you can attach your own session check.

import { base64ToBytes, type ProxyEnvelope, type SerializedMultipartBody } from "@supersolutions/super-chat-core";

export type ProxyProviderConfig = {
  baseUrl: string;
  apiKey: string | (() => string | Promise<string>);
  /**
   * How the credential rides on the upstream request. "bearer" (default)
   * sends `Authorization: Bearer <key>`; "x-api-key" sends the `x-api-key`
   * header (Anthropic's Messages API); "x-goog-api-key" sends the
   * `x-goog-api-key` header (the Gemini API); "cookie" sends it as the value
   * of the named cookie in `cookieName`.
   */
  authStyle?: "bearer" | "x-api-key" | "x-goog-api-key" | "cookie";
  /** Required when authStyle is "cookie"; kept server-side with apiKey. */
  cookieName?: string;
  // Allowed provider paths. A single `*` matches one segment; a double `*`
  // matches the remaining path. An entry may carry a method prefix
  // ("POST /files") to allow only that method — without one, any method
  // matches. That distinction matters: "POST /files" is an upload, while a
  // bare "/files" would also open GET /files, which lists every file on the
  // account.
  // e.g. ["/responses", "/responses/*", "/responses/*/cancel", "POST /files"]
  allowPaths: string[];
  headers?: Record<string, string>;
};

export type ProxyHandlerConfig = {
  providers: Record<string, ProxyProviderConfig>;
  /**
   * Called before anything is forwarded. Return `false` or a Response to reject.
   * This is where your session/rate-limit/quota logic goes: the handler has none of its own, so a
   * caller over its limit is refused here, e.g. with a 429 Response carrying `retry-after`.
   */
  authorize?: (req: Request, envelope: ProxyEnvelope) => Promise<boolean | Response> | boolean | Response;
  /** Observe every forwarded call (metering, audit log). */
  onRequest?: (envelope: ProxyEnvelope, meta: { ok: boolean; status: number; ms: number }) => void | Promise<void>;
  fetchImpl?: typeof fetch;
  /**
   * Largest accepted request body in bytes (default 64 MiB: room for base64 file parts). The envelope is
   * parsed before `authorize` runs, so without a bound anyone who can reach the route can make the server
   * buffer an arbitrarily large body.
   */
  maxBodyBytes?: number;
  /**
   * Longest wait, in milliseconds, for the upstream's response headers (default: no limit). Once headers
   * arrive the timer stops, so a long SSE stream is never cut. On expiry the upstream call is aborted and
   * the client gets a 504. Without it a provider that accepts the connection and never answers holds the
   * function until the platform kills it, and that shows up as a platform error rather than a metered 504.
   */
  upstreamTimeoutMs?: number;
};

const DEFAULT_MAX_BODY_BYTES = 64 * 1024 * 1024;

class UpstreamTimeout extends Error {}

/**
 * A signal that aborts when the client's does or when `controller` fires. `AbortSignal.any` is missing
 * on older runtimes (Node before 20.3), so fall back to forwarding the client's abort by hand.
 */
function linkSignals(client: AbortSignal, controller: AbortController): AbortSignal {
  const any = (AbortSignal as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  if (typeof any === "function") return any.call(AbortSignal, [client, controller.signal]);
  if (client.aborted) controller.abort(client.reason);
  else client.addEventListener("abort", () => controller.abort(client.reason), { once: true });
  return controller.signal;
}

export class BodyTooLarge extends Error {}

/** Read the body as text, stopping (and cancelling the stream) as soon as it passes `limit` bytes. */
export async function readBounded(request: Request, limit: number): Promise<string> {
  const declared = request.headers.get("content-length");
  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > limit) throw new BodyTooLarge();
  if (request.body === null) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw new BodyTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Build the anchored regex a wildcard path pattern compiles to. */
function compilePathPattern(pattern: string): RegExp {
  const source = pattern
    .split("/")
    .map((seg) => {
      if (seg === "**") return "@@REST@@";
      if (seg === "*") return "[^/]+";
      return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/")
    .replace("@@REST@@", ".*");
  return new RegExp(`^${source}$`);
}

// Compile a wildcard pattern into a matcher. Anchored at both ends, so no
// prefix tricks — "/responses" must not match "/responses-admin".
export function pathMatches(pattern: string, path: string): boolean {
  return compilePathPattern(pattern).test(path);
}

/** An allowlist entry, precompiled once rather than on every request it is checked against. */
type CompiledAllowEntry = { method?: string; regex: RegExp };

/** Split an allowlist entry into its optional method prefix and path pattern, and compile the pattern. */
function compileAllowEntry(entry: string): CompiledAllowEntry {
  const space = entry.indexOf(" ");
  if (space > 0 && !entry.startsWith("/")) {
    return { method: entry.slice(0, space).toUpperCase(), regex: compilePathPattern(entry.slice(space + 1).trim()) };
  }
  return { regex: compilePathPattern(entry) };
}

function compiledEntryMatches(entry: CompiledAllowEntry, method: string, path: string): boolean {
  return (!entry.method || entry.method === method.toUpperCase()) && entry.regex.test(path);
}

/** Never forwarded from the client — the credential comes from the operator. */
const STRIPPED_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "proxy-authorization",
  "x-api-key",
  "x-goog-api-key",
  "cookie",
  "host",
  "content-length",
  "content-type",
]);

const isSerializedMultipart = (b: unknown): b is SerializedMultipartBody =>
  typeof b === "object" &&
  b !== null &&
  (b as { kind?: unknown }).kind === "multipart" &&
  Array.isArray((b as { files?: unknown }).files) &&
  (b as { files: { data?: unknown }[] }).files.every((f) => typeof f?.data === "string");

// `fetch` refuses a body on these.
const BODYLESS: ReadonlySet<string> = new Set(["GET", "HEAD"]);
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
// A header value is a byte string: tab, printable ASCII and Latin-1. A line break would split the header.
const HEADER_VALUE = /^[\t\u0020-\u007e\u0080-\u00ff]*$/;

/**
 * What in an envelope `fetch` would refuse (or quietly mangle: an object header became "[object Object]", a text
 * `query` became `?0=a&1=b`). That is the client's mistake, so it is a 400 and is not metered as an upstream failure.
 */
function envelopeMistake(envelope: { method: string; headers?: unknown; query?: unknown; body?: unknown }): string | null {
  const { headers, query } = envelope;
  if (headers !== undefined && headers !== null) {
    if (!isRecord(headers)) return "headers must be an object of header names to text.";
    for (const [name, value] of Object.entries(headers)) {
      if (!HEADER_NAME.test(name) || typeof value !== "string" || !HEADER_VALUE.test(value)) {
        return `Header "${name.slice(0, 64)}" is not valid: a header name is a token and its value is text without line breaks.`;
      }
    }
  }
  if (query !== undefined && query !== null) {
    if (!isRecord(query)) return "query must be an object.";
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
        return `Query "${name.slice(0, 64)}" must be text, a number or a boolean.`;
      }
    }
  }
  if (BODYLESS.has(envelope.method) && envelope.body !== undefined && envelope.body !== null) {
    return `${envelope.method} cannot carry a body.`;
  }
  return null;
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function createProxyHandler(config: ProxyHandlerConfig) {
  const doFetch = config.fetchImpl ?? globalThis.fetch;
  const maxBodyBytes = config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const upstreamTimeoutMs = config.upstreamTimeoutMs;
  // Failing at construction beats a NaN or 0 that silently means "no limit" or "fail every call".
  if (upstreamTimeoutMs !== undefined && !(Number.isFinite(upstreamTimeoutMs) && upstreamTimeoutMs > 0 && upstreamTimeoutMs <= 2_147_483_647)) {
    // setTimeout treats anything above this (2^31 - 1) as 1 ms, which would 504 every call.
    throw new RangeError("upstreamTimeoutMs must be a positive number of milliseconds, at most 2147483647.");
  }
  // Precompiled once per provider, at construction time — not per allowPaths
  // entry per incoming request, which is how many requests a proxy handler is
  // built to serve.
  const compiledAllowPaths = new Map<string, CompiledAllowEntry[]>(
    Object.entries(config.providers).map(([providerId, provider]) => [providerId, provider.allowPaths.map(compileAllowEntry)]),
  );

  return async function handle(request: Request): Promise<Response> {
    const startedAt = Date.now();
    let envelope: ProxyEnvelope;
    try {
      const parsed: unknown = JSON.parse(await readBounded(request, maxBodyBytes));
      // A bare `null`, a number or an envelope without a string provider, path or method used to throw
      // further down and surface as an unhandled error instead of a 400.
      if (!isRecord(parsed) || typeof parsed.provider !== "string" || typeof parsed.path !== "string" || typeof parsed.method !== "string") {
        throw new Error("not an envelope");
      }
      // A method is a token (`GET`, `PATCH`), upper-cased: `fetch` only does that for six of them, so a lower-case
      // `patch` went upstream as written, and anything else (`GET /x`, `CONNECT`) failed inside `fetch` and was
      // reported, and metered, as an upstream failure (502) instead of the client's mistake.
      if (!/^[A-Za-z]{1,16}$/.test(parsed.method) || /^(?:CONNECT|TRACE|TRACK)$/i.test(parsed.method)) {
        throw new Error("not an envelope");
      }
      envelope = { ...parsed, method: parsed.method.toUpperCase() } as unknown as ProxyEnvelope;
    } catch (e) {
      if (e instanceof BodyTooLarge) return json({ error: { message: `Request body exceeds ${maxBodyBytes} bytes.` } }, 413);
      return json({ error: { message: "Body must be a JSON proxy envelope." } }, 400);
    }

    // An own entry only: `__proto__` or `constructor` is not a provider, and must read as unknown, not as a provider with no paths.
    const provider = Object.hasOwn(config.providers, envelope.provider) ? config.providers[envelope.provider] : undefined;
    if (!provider) {
      return json({ error: { message: `Unknown provider "${envelope.provider}".` } }, 404);
    }

    // Normalize before matching so "/responses/../files" can't slip past the
    // allowlist and reach an endpoint the operator never opened up.
    const path = normalizePath(envelope.path);
    const allowed = compiledAllowPaths.get(envelope.provider) ?? [];
    if (!path || !allowed.some((entry) => compiledEntryMatches(entry, envelope.method, path))) {
      return json({ error: { message: `Path "${envelope.path}" is not allowed for ${envelope.provider}.` } }, 403);
    }

    if (config.authorize) {
      const verdict = await config.authorize(request, envelope);
      if (verdict instanceof Response) return verdict;
      if (verdict === false) return json({ error: { message: "Not authorized." } }, 401);
    }

    const mistake = envelopeMistake(envelope);
    if (mistake) return json({ error: { message: mistake } }, 400);

    const url = new URL(`${provider.baseUrl.replace(/\/$/, "")}${path}`);
    for (const [k, v] of Object.entries(envelope.query ?? {})) {
      // Gemini also accepts the key as `?key=`: a client must not bring its own credential that way.
      if (provider.authStyle === "x-goog-api-key" && k.toLowerCase() === "key") continue;
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }

    const apiKey = typeof provider.apiKey === "function" ? await provider.apiKey() : provider.apiKey;
    const headers: Record<string, string> = {};
    // Client-requested upstream headers (org ids, beta flags, an MCP session
    // id) go in first, minus anything credential-shaped — then the key and the
    // operator's own headers are applied ON TOP, so a client can request
    // headers but never substitute the credential.
    for (const [k, v] of Object.entries(envelope.headers ?? {})) {
      const key = k.toLowerCase();
      if (STRIPPED_HEADERS.has(key)) continue;
      headers[key] = v;
    }
    // An empty key means "this upstream has no bearer auth" (a local MCP
    // server) rather than `Bearer ` garbage.
    if (apiKey) {
      if (provider.authStyle === "x-api-key") headers["x-api-key"] = apiKey;
      else if (provider.authStyle === "x-goog-api-key") headers["x-goog-api-key"] = apiKey;
      else if (provider.authStyle === "cookie") {
        if (!provider.cookieName || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(provider.cookieName)) {
          return json({ error: { message: `Provider "${envelope.provider}" has an invalid cookie configuration.` } }, 500);
        }
        // The inbound Cookie header is stripped above. This is the operator's
        // session only, and CR/LF would otherwise turn it into header injection.
        if (/[\r\n]/.test(apiKey)) {
          return json({ error: { message: `Provider "${envelope.provider}" has an invalid credential.` } }, 500);
        }
        headers.cookie = `${provider.cookieName}=${apiKey}`;
      } else headers["authorization"] = `Bearer ${apiKey}`;
    }
    for (const [k, v] of Object.entries(provider.headers ?? {})) headers[k.toLowerCase()] = v;
    if (envelope.stream) headers["accept"] = "text/event-stream";

    let body: BodyInit | undefined;
    if (isSerializedMultipart(envelope.body)) {
      // Rebuild the FormData the client couldn't send through the JSON
      // envelope. No content-type — fetch supplies the multipart boundary.
      const parts = envelope.body as { fields?: unknown; files: { field?: unknown; filename?: unknown; mediaType?: unknown }[] };
      const fieldsOk = parts.fields === undefined || (isRecord(parts.fields) && Object.values(parts.fields).every((v) => typeof v === "string"));
      const filesOk = parts.files.every(
        (f) => typeof f === "object" && f !== null && typeof f.field === "string" && typeof f.filename === "string" && (f.mediaType === undefined || typeof f.mediaType === "string"),
      );
      if (!fieldsOk || !filesOk) {
        return json({ error: { message: "A multipart body needs text fields and files that each have a field name and a filename." } }, 400);
      }
      const form = new FormData();
      for (const [k, v] of Object.entries(envelope.body.fields ?? {})) form.set(k, v);
      for (const f of envelope.body.files) {
        let bytes: Uint8Array;
        try {
          bytes = base64ToBytes(f.data);
        } catch {
          return json({ error: { message: `File part "${f.field}" is not valid base64.` } }, 400);
        }
        form.set(f.field, new Blob([bytes as BlobPart], f.mediaType ? { type: f.mediaType } : {}), f.filename);
      }
      body = form;
    } else if (envelope.body !== undefined && !BODYLESS.has(envelope.method)) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(envelope.body);
    }

    let upstream: Response;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (upstreamTimeoutMs === undefined) {
        upstream = await doFetch(url.toString(), { method: envelope.method, headers, body, signal: request.signal });
      } else {
        const deadline = new AbortController();
        // The same signal stays on the fetch after headers, so a client that disconnects mid-stream
        // still cancels the upstream; only the deadline is disarmed.
        const signal = linkSignals(request.signal, deadline);
        const pending = doFetch(url.toString(), { method: envelope.method, headers, body, signal });
        // Raced rather than trusted to the abort alone: a fetch implementation that ignores its signal
        // would otherwise hang just as long as the provider does.
        const expired = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            deadline.abort(new UpstreamTimeout());
            reject(new UpstreamTimeout());
            // A response that lands after the 504 has nobody to read it; release its connection.
            pending.then(
              (late) => late.body?.cancel().catch(() => undefined),
              () => undefined,
            );
          }, upstreamTimeoutMs);
        });
        upstream = await Promise.race([pending, expired]).finally(() => clearTimeout(timer));
      }
    } catch (e) {
      if (e instanceof UpstreamTimeout) {
        await config.onRequest?.(envelope, { ok: false, status: 504, ms: Date.now() - startedAt });
        return json({ error: { message: `Upstream did not respond within ${upstreamTimeoutMs} ms.` } }, 504);
      }
      await config.onRequest?.(envelope, { ok: false, status: 502, ms: Date.now() - startedAt });
      return json({ error: { message: e instanceof Error ? e.message : "Upstream fetch failed." } }, 502);
    }

    await config.onRequest?.(envelope, { ok: upstream.ok, status: upstream.status, ms: Date.now() - startedAt });

    // Stream straight through — buffering an SSE body here would defeat the
    // point of streaming and stall the first token behind the last one.
    const outHeaders = new Headers();
    const contentType = upstream.headers.get("content-type");
    if (contentType) outHeaders.set("content-type", contentType);
    const retryAfter = upstream.headers.get("retry-after");
    if (retryAfter) outHeaders.set("retry-after", retryAfter);
    // MCP Streamable HTTP assigns the session on the initialize response; the
    // client must see it to send it back on every later call.
    const mcpSession = upstream.headers.get("mcp-session-id");
    if (mcpSession) outHeaders.set("mcp-session-id", mcpSession);
    if (envelope.stream) {
      outHeaders.set("cache-control", "no-cache, no-transform");
      outHeaders.set("connection", "keep-alive");
    }

    return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
  };
}

// The allowlist matches the path as written, but the upstream URL is then built with
// `new URL(base + path)`, which reads some paths differently. Anything it would
// reinterpret must be refused here, or the allowlist is checked against a path that is
// not the one that gets requested:
//   • `\` is a slash to a WHATWG URL parser (`/a/..\b` is `/a/../b`);
//   • `?` and `#` start a query or a fragment (`/responses/x?admin=1` injects a query);
//   • control characters are stripped (`/a\nb` is `/ab`);
//   • an encoded `/` or `\` may be decoded by the upstream into a separator.
const UNSAFE_PATH = /[\\?#\u0000-\u001f\u007f]|%(?:2f|5c)/i;
// `.` and `..` spelled with percent-encoding (`%2e%2e`): a URL parser resolves them
// (`/responses/%2e%2e` is `/`), a plain comparison with ".." does not.
const ENCODED_DOT_SEGMENT = /^(?:\.|%2e){1,2}$/i;

/** Resolve `.`/`..` segments; reject anything that escapes the root or that a URL parser would reinterpret. */
function normalizePath(input: string): string | null {
  if (typeof input !== "string" || !input.startsWith("/") || UNSAFE_PATH.test(input)) return null;
  const out: string[] = [];
  for (const seg of input.split("/")) {
    if (seg !== "." && seg !== ".." && ENCODED_DOT_SEGMENT.test(seg)) return null;
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return `/${out.join("/")}`;
}
