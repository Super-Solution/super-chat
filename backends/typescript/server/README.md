# @supersolutions/super-chat-server

The server-side half of superchat's `ProxyTransport` from
[@supersolutions/super-chat-core](../../../packages/core/README.md). `createProxyHandler` takes a `Request` and
returns a `Response`, so it drops into a Next.js route handler, a Hono route, a Cloudflare Worker
or `Bun.serve` unchanged.

This package holds your provider key and forwards client-supplied paths, so it is kept apart from
the browser-safe core on purpose: nothing in `core`, `client` or the UI bindings imports it.
Providers must be registered explicitly with an allowlist of paths; the client can never set
`Authorization`; `authorize` receives the raw `Request` so you can attach a session check.

## Limits

- **`maxBodyBytes`** (default 64 MiB) caps the request body. The envelope is parsed before
  `authorize` runs, so this is what stops an unauthenticated caller from making the server buffer
  an arbitrarily large body. Over the cap the client gets a 413.
- **`upstreamTimeoutMs`** (default: none) caps how long the handler waits for the provider's
  response *headers* (at most 2147483647 ms; a larger value throws a `RangeError`, because `setTimeout` would clamp it to 1 ms). On expiry the upstream call is aborted, the client gets a 504 with the usual
  `{ "error": { "message": … } }` body, and `onRequest` sees `status: 504`. The timer stops as soon
  as headers arrive, so a long SSE stream is never cut. A client that disconnects still aborts the
  upstream call, before or after headers, whether or not this is set. Without it, a provider that
  accepts the connection and never answers holds your function until the platform kills it.

```ts
createProxyHandler({
  providers: { openai: { baseUrl: "https://api.openai.com/v1", apiKey: process.env.OPENAI_API_KEY!, allowPaths: ["/responses"] } },
  upstreamTimeoutMs: 30_000,
});
```

The handler does no rate limiting or quota accounting of its own. That belongs in `authorize`:
it runs before anything is forwarded, so return a `Response` from it to refuse a call, for
example `new Response(JSON.stringify({ error: { message: "Slow down." } }), { status: 429, headers: { "retry-after": "10" } })`.
Use `onRequest` to record what each call cost.

## Memory API

`createMemoryHandler(store, { scope })` is the server half of core's `createRestMemoryStore`: the
same `Request → Response` shape, serving `GET`/`POST {basePath}` and `PUT`/`DELETE {basePath}/{key}`.
`scope(req)` is required and reads whose memory it is from your session, never from the browser.
`createSqlMemoryStore({ query, scope })` is a Postgres-ready store over one table (pass your
driver's query function; `memorySqlSchema()` is the table). See
[Memory on your server](../../../docs/guide/context.md#memory-on-your-server).

Part of the [superchat](../../../README.md) monorepo.

## Actions over HTTP and MCP

`createActionHandler` serves actions made with core's `defineAction` at `POST /actions/:name`, and
`createMcpServer` exposes them as an MCP server (Streamable HTTP or stdio). Both apply the same
preset allowlist, schema check and `side: "confirm"` rule as the agent, and both require
`authorize` (they throw without it) whenever an exposed action is not `side: "read"`. See
[docs/guide/actions.md](../../../docs/guide/actions.md).

## Install

```bash
pnpm add @supersolutions/super-chat-core @supersolutions/super-chat-server
```

## Develop

```bash
pnpm --filter @supersolutions/super-chat-server build
pnpm --filter @supersolutions/super-chat-server typecheck
pnpm vitest run backends/typescript/server
```
