import { describe, expect, it, vi } from "vitest";
import { createProxyTransport } from "@supersolutions/super-chat-core";
import { createProxyHandler, pathMatches } from "./handler.js";

const envelope = (over: Record<string, unknown> = {}) =>
  new Request("http://app.local/api/agent", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "openai", path: "/responses", method: "POST", body: {}, ...over }),
  });

const okUpstream = () => vi.fn(async () => new Response(JSON.stringify({ id: "resp_1" }), { status: 200 }));

describe("pathMatches", () => {
  it("anchors both ends so a prefix cannot sneak through", () => {
    expect(pathMatches("/responses", "/responses")).toBe(true);
    // Without anchoring, "/responses" would match "/responses-admin".
    expect(pathMatches("/responses", "/responses-admin")).toBe(false);
    expect(pathMatches("/responses", "/v1/responses")).toBe(false);
  });

  it("matches one segment with * and the rest with **", () => {
    expect(pathMatches("/responses/*", "/responses/resp_1")).toBe(true);
    expect(pathMatches("/responses/*", "/responses/resp_1/cancel")).toBe(false);
    expect(pathMatches("/responses/*/cancel", "/responses/resp_1/cancel")).toBe(true);
    expect(pathMatches("/files/**", "/files/a/b/c")).toBe(true);
  });
});

describe("createProxyHandler", () => {
  const config = (fetchImpl: typeof fetch) => ({
    providers: {
      openai: { baseUrl: "https://api.openai.com/v1", apiKey: "sk-test", allowPaths: ["/responses", "/responses/*", "/responses/*/cancel"] },
    },
    fetchImpl,
  });

  it("forwards an allowed path with the key attached", async () => {
    const upstream = okUpstream();
    const res = await createProxyHandler(config(upstream as never))(envelope());

    expect(res.status).toBe(200);
    const [url, init] = upstream.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect((init.headers as Record<string, string>)["authorization"]).toBe("Bearer sk-test");
  });

  it("refuses a path the operator never allowlisted", async () => {
    // Without this, the route is an open relay for the operator's API key.
    const upstream = okUpstream();
    const res = await createProxyHandler(config(upstream as never))(envelope({ path: "/fine_tuning/jobs" }));

    expect(res.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("refuses a traversal that would escape the allowlist", async () => {
    const upstream = okUpstream();
    const res = await createProxyHandler(config(upstream as never))(envelope({ path: "/responses/../fine_tuning/jobs" }));

    expect(res.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  // The upstream URL is built with `new URL(base + path)`, which reinterprets these. If the
  // allowlist saw the path as written, each would reach an endpoint the operator never opened.
  it.each([
    ["an encoded dot segment, which a URL parser resolves to the provider root", "/responses/%2e%2e"],
    ["a mixed-case encoded dot segment", "/responses/%2E%2e"],
    ["an encoded single dot segment", "/responses/%2e"],
    ["a query smuggled into the path", "/responses/x?admin=1"],
    ["a fragment", "/responses/x#frag"],
    ["a backslash, which a URL parser reads as a slash", "/responses/..\\fine_tuning"],
    ["an encoded slash", "/responses/a%2Fb"],
    ["an encoded backslash", "/responses/a%5cb"],
    ["a control character, which a URL parser strips", "/responses/a\nb"],
    ["a NUL", "/responses/a\u0000b"],
  ])("refuses %s", async (_name, path) => {
    const upstream = okUpstream();
    const res = await createProxyHandler(config(upstream as never))(envelope({ path, method: "GET", body: undefined }));

    expect(res.status).toBe(403);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("still forwards ordinary names that merely look unusual", async () => {
    // Refusing what a URL parser would reinterpret must not break legitimate ids.
    for (const [path, forwarded] of [
      ["/responses/resp%20id", "https://api.openai.com/v1/responses/resp%20id"],
      ["/responses/100%25", "https://api.openai.com/v1/responses/100%25"],
      ["/responses/a.b", "https://api.openai.com/v1/responses/a.b"],
      ["/responses/...", "https://api.openai.com/v1/responses/..."],
      ["/responses/%2e%2e%2e", "https://api.openai.com/v1/responses/%2e%2e%2e"],
      ["//responses///resp_1/", "https://api.openai.com/v1/responses/resp_1"],
    ] as const) {
      const upstream = okUpstream();
      const res = await createProxyHandler(config(upstream as never))(envelope({ path, method: "GET", body: undefined }));

      expect(res.status, path).toBe(200);
      const [url] = upstream.mock.calls[0] as unknown as [string];
      expect(url, path).toBe(forwarded);
    }
  });

  it("ignores a client-supplied Authorization header", async () => {
    // The client must never be able to substitute its own credential.
    const upstream = okUpstream();
    const req = new Request("http://app.local/api/agent", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer sk-attacker" },
      body: JSON.stringify({ provider: "openai", path: "/responses", method: "POST", body: {} }),
    });
    await createProxyHandler(config(upstream as never))(req);

    const [, init] = upstream.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["authorization"]).toBe("Bearer sk-test");
  });

  it("rejects an unknown provider", async () => {
    const res = await createProxyHandler(config(okUpstream() as never))(envelope({ provider: "anthropic" }));
    expect(res.status).toBe(404);
  });

  it("reads the names of Object.prototype members as unknown providers, not as providers with no paths", async () => {
    for (const provider of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      const res = await createProxyHandler(config(okUpstream() as never))(envelope({ provider }));
      expect(res.status, provider).toBe(404);
    }
  });

  it("runs the host authorize hook before forwarding", async () => {
    const upstream = okUpstream();
    const res = await createProxyHandler({ ...config(upstream as never), authorize: () => false })(envelope());

    expect(res.status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  });

  it("appends query params for job polling", async () => {
    const upstream = okUpstream();
    await createProxyHandler(config(upstream as never))(
      envelope({ path: "/responses/resp_1", method: "GET", body: undefined, query: { stream: true, starting_after: 12 } }),
    );

    const [url] = upstream.mock.calls[0] as unknown as [string];
    expect(url).toContain("/responses/resp_1?");
    expect(url).toContain("starting_after=12");
  });

  it("scopes an allowlist entry to its method prefix", async () => {
    // "POST /files" is an upload; a bare "/files" would also open GET /files,
    // which lists every file on the account.
    const upstream = okUpstream();
    const cfg = {
      providers: { openai: { baseUrl: "https://api.openai.com/v1", apiKey: "sk-test", allowPaths: ["POST /files"] } },
      fetchImpl: upstream as never,
    };
    const post = await createProxyHandler(cfg)(envelope({ path: "/files" }));
    expect(post.status).toBe(200);
    const get = await createProxyHandler(cfg)(envelope({ path: "/files", method: "GET", body: undefined }));
    expect(get.status).toBe(403);
  });

  it("matches any method for an entry without a prefix", async () => {
    const upstream = okUpstream();
    const res = await createProxyHandler(config(upstream as never))(envelope({ path: "/responses/resp_1", method: "GET", body: undefined }));
    expect(res.status).toBe(200);
  });

  it("forwards sanitized envelope headers and passes mcp-session-id back", async () => {
    const upstream = vi.fn(
      async () => new Response("{}", { status: 200, headers: { "content-type": "application/json", "mcp-session-id": "sess_9" } }),
    );
    const res = await createProxyHandler(config(upstream as never))(
      envelope({
        headers: {
          "Mcp-Session-Id": "sess_9",
          "OpenAI-Beta": "assistants=v2",
          // None of these may reach upstream — the credential is the operator's.
          authorization: "Bearer sk-attacker",
          cookie: "session=stolen",
          host: "evil.example",
        },
      }),
    );

    const [, init] = upstream.mock.calls[0] as unknown as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["mcp-session-id"]).toBe("sess_9");
    expect(headers["openai-beta"]).toBe("assistants=v2");
    expect(headers["authorization"]).toBe("Bearer sk-test");
    expect(headers["cookie"]).toBeUndefined();
    expect(headers["host"]).toBeUndefined();
    // …and the session id assigned upstream is visible to the client.
    expect(res.headers.get("mcp-session-id")).toBe("sess_9");
  });

  it("omits the authorization header entirely for a keyless provider", async () => {
    // An MCP server with no bearer auth must not receive "Bearer ".
    const upstream = okUpstream();
    await createProxyHandler({
      providers: { mcp: { baseUrl: "http://mcp.local", apiKey: "", allowPaths: ["POST /"] } },
      fetchImpl: upstream as never,
    })(envelope({ provider: "mcp", path: "/" }));

    const [, init] = upstream.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["authorization"]).toBeUndefined();
  });

  it("attaches a server-held session as a named cookie", async () => {
    // Not every upstream takes a bearer token. An internal service that only
    // knows session cookies is reachable the same way, with the session held
    // server-side like any other credential.
    const upstream = okUpstream();
    await createProxyHandler({
      providers: {
        intranet: {
          baseUrl: "https://intranet.example",
          apiKey: "server-session",
          authStyle: "cookie",
          cookieName: "session",
          allowPaths: ["GET /api/records/*/document"],
        },
      },
      fetchImpl: upstream as never,
    })(envelope({ provider: "intranet", path: "/api/records/rec-1/document", method: "GET", body: undefined }));

    const [url, init] = upstream.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://intranet.example/api/records/rec-1/document");
    expect((init.headers as Record<string, string>).cookie).toBe("session=server-session");
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it("sends a Gemini key as x-goog-api-key and never forwards a client's own", async () => {
    const upstream = okUpstream();
    await createProxyHandler({
      providers: {
        gemini: {
          baseUrl: "https://generativelanguage.googleapis.com/v1beta",
          apiKey: "server-key",
          authStyle: "x-goog-api-key",
          allowPaths: ["POST /models/*"],
        },
      },
      fetchImpl: upstream as never,
    })(
      envelope({
        provider: "gemini",
        path: "/models/gemini-4-hydrogen:streamGenerateContent",
        query: { alt: "sse" },
        headers: { "x-goog-api-key": "client-key" },
      }),
    );

    const [url, init] = upstream.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("server-key");
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it("strips a client-supplied `key` query parameter for the Gemini auth style", async () => {
    const upstream = okUpstream();
    await createProxyHandler({
      providers: {
        gemini: {
          baseUrl: "https://generativelanguage.googleapis.com/v1beta",
          apiKey: "server-key",
          authStyle: "x-goog-api-key",
          allowPaths: ["POST /models/*"],
        },
      },
      fetchImpl: upstream as never,
    })(envelope({ provider: "gemini", path: "/models/gemini-4-hydrogen:generateContent", query: { key: "client-key", KEY: "again", alt: "sse" } }));

    const [url] = upstream.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent?alt=sse");
  });

  it("round-trips a request built by ProxyTransport", async () => {
    // The two halves must agree on the envelope shape; this is the contract test.
    const upstream = okUpstream();
    const handler = createProxyHandler(config(upstream as never));
    const transport = createProxyTransport({
      url: "http://app.local/api/agent",
      fetchImpl: ((input: RequestInfo, init?: RequestInit) => handler(new Request(input as string, init))) as typeof fetch,
    });

    const res = await transport.fetch({ provider: "openai", path: "/responses/resp_9/cancel", method: "POST", body: { a: 1 } });
    expect(res.status).toBe(200);
    const [url] = upstream.mock.calls[0] as unknown as [string];
    expect(url).toBe("https://api.openai.com/v1/responses/resp_9/cancel");
  });
});

describe("createProxyHandler request bodies", () => {
  const cfg = (extra: Record<string, unknown> = {}) => ({
    providers: { openai: { baseUrl: "https://api.openai.com/v1", apiKey: "sk-test", allowPaths: ["/responses"] } },
    fetchImpl: okUpstream() as never,
    ...extra,
  });
  const raw = (body: string) => new Request("http://app.local/api/agent", { method: "POST", body });

  it("answers 400, not an unhandled error, for JSON that is not an envelope", async () => {
    const handle = createProxyHandler(cfg());
    for (const body of ["null", "42", "[]", '"x"', "{}", '{"provider":"openai"}', '{"provider":"openai","path":"/responses"}']) {
      const res = await handle(raw(body));
      expect(res.status, body).toBe(400);
    }
  });

  it("cuts a body off at maxBodyBytes, before authorize runs", async () => {
    const authorize = vi.fn(() => true);
    const handle = createProxyHandler(cfg({ maxBodyBytes: 1024, authorize }));
    const res = await handle(raw(JSON.stringify({ provider: "openai", path: "/responses", method: "POST", body: { pad: "x".repeat(4096) } })));
    expect(res.status).toBe(413);
    expect(authorize).not.toHaveBeenCalled();
  });

  it("stops reading a body that never declares its length", async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(64 * 1024));
      },
    });
    const handle = createProxyHandler(cfg({ maxBodyBytes: 256 * 1024 }));
    const res = await handle(new Request("http://app.local/api/agent", { method: "POST", body: stream, duplex: "half" } as RequestInit));
    expect(res.status).toBe(413);
    expect(pulled).toBeLessThan(20);
  });
});

describe("createProxyHandler envelope mistakes", () => {
  const config = (fetchImpl: typeof fetch) => ({
    providers: { openai: { baseUrl: "https://api.openai.com/v1", apiKey: "sk-test", allowPaths: ["/responses", "/responses/*"] } },
    fetchImpl,
    onRequest: vi.fn(),
  });

  it.each([
    ["a GET with a body", { method: "GET", path: "/responses/r1", body: { a: 1 } }],
    ["a header value with a line break", { headers: { "x-a": "b\r\nx-evil: 1" } }],
    ["a header name with a space", { headers: { "x a": "b" } }],
    ["a header value that is not text", { headers: { "x-a": { z: 1 } } }],
    ["a header value outside Latin-1", { headers: { "x-a": "é😀" } }],
    ["headers that are not an object", { headers: "abc" }],
    ["a query that is text", { query: "abc" }],
    ["a query value that is an object", { query: { a: { b: 1 } } }],
    ["multipart fields that are text", { body: { kind: "multipart", fields: "abc", files: [] } }],
    ["a multipart file without a name", { body: { kind: "multipart", files: [{ data: "aGk=" }] } }],
  ])("answers 400 for %s, never reaches the provider and is not metered as an upstream failure", async (_name, over) => {
    const upstream = okUpstream();
    const cfg = config(upstream as never);
    const res = await createProxyHandler(cfg)(envelope(over));
    expect(res.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
    expect(cfg.onRequest).not.toHaveBeenCalled();
  });

  it("still forwards a GET that sends no body (or a null one) and a query of text, numbers and booleans", async () => {
    const upstream = okUpstream();
    const handle = createProxyHandler(config(upstream as never));
    expect((await handle(envelope({ method: "GET", path: "/responses/r1", body: undefined, query: { a: "x", n: 2, b: true, z: null } }))).status).toBe(200);
    expect((await handle(envelope({ method: "GET", path: "/responses/r1", body: null }))).status).toBe(200);
    const [, init] = (upstream.mock.calls[1] as unknown as [string, RequestInit])
    expect(init.body).toBeUndefined();
    expect((upstream.mock.calls[0] as unknown as [string])[0]).toBe("https://api.openai.com/v1/responses/r1?a=x&n=2&b=true");
  });
});

describe("createProxyHandler upstreamTimeoutMs", () => {
  const providers = { openai: { baseUrl: "https://api.openai.com/v1", apiKey: "sk-test", allowPaths: ["/responses"] } };
  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const signalOf = (fetchImpl: ReturnType<typeof vi.fn>) => (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].signal as AbortSignal;

  /** A client request whose connection the test can drop. */
  const abortable = (over: Record<string, unknown> = {}) => {
    const client = new AbortController();
    const request = new Request("http://app.local/api/agent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ provider: "openai", path: "/responses", method: "POST", body: {}, ...over }),
      signal: client.signal,
    });
    return { client, request };
  };

  /** An upstream that keeps a stream open, one chunk every `every` ms, until it has sent `count`. */
  const slowStream = (count: number, every: number) =>
    new ReadableStream<Uint8Array>({
      async start(controller) {
        for (let i = 0; i < count; i++) {
          await delay(every);
          try {
            controller.enqueue(new TextEncoder().encode(`data: ${i}\n\n`));
          } catch {
            return; // cancelled by the reader
          }
        }
        controller.close();
      },
    });

  it("answers 504 when the upstream sends no headers in time, even if fetch ignores its signal", async () => {
    // Never settles and never looks at the signal: the worst case a host's fetch can be.
    const upstream = vi.fn(() => new Promise<Response>(() => undefined));
    const onRequest = vi.fn();
    const res = await createProxyHandler({ providers, fetchImpl: upstream as never, upstreamTimeoutMs: 30, onRequest })(envelope());

    expect(res.status).toBe(504);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.json()).toEqual({ error: { message: "Upstream did not respond within 30 ms." } });
    expect(onRequest).toHaveBeenCalledWith(expect.objectContaining({ provider: "openai" }), expect.objectContaining({ ok: false, status: 504 }));
    expect(signalOf(upstream).aborted).toBe(true);
  });

  it("does not cut a stream that keeps sending after its headers for longer than the timeout", async () => {
    const upstream = vi.fn(async () => new Response(slowStream(5, 20), { status: 200, headers: { "content-type": "text/event-stream" } }));
    const res = await createProxyHandler({ providers, fetchImpl: upstream as never, upstreamTimeoutMs: 30 })(envelope({ stream: true }));

    expect(res.status).toBe(200);
    // About 100 ms of body against a 30 ms deadline.
    expect(await res.text()).toBe("data: 0\n\ndata: 1\n\ndata: 2\n\ndata: 3\n\ndata: 4\n\n");
    expect(signalOf(upstream).aborted).toBe(false);
  });

  it("still aborts the upstream when the client disconnects before headers", async () => {
    const upstream = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted")), { once: true })),
    );
    const onRequest = vi.fn();
    const { client, request } = abortable();
    const pending = createProxyHandler({ providers, fetchImpl: upstream as never, upstreamTimeoutMs: 10_000, onRequest })(request);
    await delay(10);
    client.abort();
    const res = await pending;

    expect(signalOf(upstream).aborted).toBe(true);
    // The client leaving is not the provider being slow, so it is not reported as a timeout.
    expect(res.status).toBe(502);
    expect(onRequest).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ status: 502 }));
  });

  it("still aborts the upstream when the client disconnects after headers", async () => {
    const upstream = vi.fn(async () => new Response(slowStream(50, 20), { status: 200, headers: { "content-type": "text/event-stream" } }));
    const { client, request } = abortable({ stream: true });
    const res = await createProxyHandler({ providers, fetchImpl: upstream as never, upstreamTimeoutMs: 10_000 })(request);

    expect(res.status).toBe(200);
    expect(signalOf(upstream).aborted).toBe(false);
    client.abort();
    expect(signalOf(upstream).aborted).toBe(true);
    await res.body?.cancel();
  });

  it("links the client's abort by hand on a runtime without AbortSignal.any", async () => {
    const any = Object.getOwnPropertyDescriptor(AbortSignal, "any");
    Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true, writable: true });
    try {
      const upstream = vi.fn(async () => new Response(slowStream(50, 20), { status: 200, headers: { "content-type": "text/event-stream" } }));
      const { client, request } = abortable({ stream: true });
      const res = await createProxyHandler({ providers, fetchImpl: upstream as never, upstreamTimeoutMs: 10_000 })(request);

      expect(signalOf(upstream).aborted).toBe(false);
      client.abort();
      expect(signalOf(upstream).aborted).toBe(true);
      await res.body?.cancel();

      const hung = vi.fn(() => new Promise<Response>(() => undefined));
      expect((await createProxyHandler({ providers, fetchImpl: hung as never, upstreamTimeoutMs: 20 })(envelope())).status).toBe(504);
    } finally {
      if (any) Object.defineProperty(AbortSignal, "any", any);
    }
  });

  it("applies no deadline when the option is unset", async () => {
    const upstream = vi.fn(async () => {
      await delay(60);
      return new Response(JSON.stringify({ id: "resp_1" }), { status: 200 });
    });
    const { request } = abortable();
    const res = await createProxyHandler({ providers, fetchImpl: upstream as never })(request);

    expect(res.status).toBe(200);
    // Unset means the client's own signal goes upstream as before, untouched.
    expect(signalOf(upstream)).toBe(request.signal);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648, 3e9])("refuses %s as a timeout at construction", (upstreamTimeoutMs) => {
    expect(() => createProxyHandler({ providers, upstreamTimeoutMs })).toThrow(RangeError);
  });
});

