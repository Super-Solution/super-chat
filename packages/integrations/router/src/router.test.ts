import { describe, expect, it } from "vitest";
import { AgentError, type Message, type NormalizedRequest, type StreamEvent } from "@supersolutions/super-harness-core";
import { GatewayError, type InferenceGateway, type InferenceRequest, type StreamEvent as RouterEvent } from "@supersolutions/super-protocol";
import { createSuperRouterGateway, createSuperRouterProvider } from "./index.js";

const user = (text: string): Message => ({ id: "m", role: "user", parts: [{ type: "text", text }] });
const req = (over: Partial<NormalizedRequest> = {}): NormalizedRequest => ({ model: "support-chat", messages: [user("hi")], ...over });

function sse(frames: [string, object][]): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const [event, data] of frames) c.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      c.close();
    },
  });
  return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
}

describe("createSuperRouterGateway", () => {
  it("posts the invocation with auth and an idempotency key, and returns the result", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const gateway = createSuperRouterGateway({
      baseUrl: "https://router.example.com/",
      apiKey: "sr_key",
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, init });
        return Response.json({ id: "r1", execution_status: "succeeded", billing_status: "settled", output: { role: "assistant", content: "Hello" }, usage: { status: "confirmed" } });
      }) as typeof fetch,
    });
    const result = await gateway.infer({ service: "s", customer_id: "c", messages: [{ role: "user", content: "hi" }], max_output_tokens: 64 }, "key-1");
    expect(result.output?.content).toBe("Hello");
    const { url, init } = seen[0]!;
    expect(url).toBe("https://router.example.com/v1/inferences");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer sr_key");
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe("key-1");
    expect(JSON.parse(init.body as string)).toEqual({ service: "s", customer_id: "c", input: { messages: [{ role: "user", content: "hi" }] }, limits: { max_output_tokens: 64 }, stream: false });
  });

  it("follows a 303 replay to the stored request", async () => {
    const calls: string[] = [];
    const gateway = createSuperRouterGateway({
      baseUrl: "https://r.test",
      apiKey: "k",
      fetch: (async (url: string) => {
        calls.push(url);
        if (url.endsWith("/v1/inferences")) return new Response(null, { status: 303, headers: { Location: "/v1/requests/req_9" } });
        return Response.json({ id: "req_9", execution_status: "succeeded", billing_status: "settled", output: { role: "assistant", content: "stored" }, usage: { status: "confirmed" } });
      }) as typeof fetch,
    });
    expect((await gateway.infer({ service: "s", customer_id: "c", messages: [] }, "k")).output?.content).toBe("stored");
    expect(calls[1]).toBe("https://r.test/v1/requests/req_9");
  });

  it("streams events, and reports a replayed key as a replay event", async () => {
    const ok = createSuperRouterGateway({
      baseUrl: "https://r.test",
      apiKey: "k",
      fetch: (async () => sse([["output.delta", { request_id: "r", sequence: 1, text: "Hi" }], ["request.completed", { request_id: "r", sequence: 2, execution_status: "succeeded", billing_status: "settled" }]])) as typeof fetch,
    });
    const types: string[] = [];
    for await (const e of ok.stream({ service: "s", customer_id: "c", messages: [] }, "k")) types.push(e.type);
    expect(types).toEqual(["output.delta", "request.completed"]);

    const replay = createSuperRouterGateway({ baseUrl: "https://r.test", apiKey: "k", fetch: (async () => new Response(null, { status: 303, headers: { Location: "/v1/requests/req_1" } })) as typeof fetch });
    const out: RouterEvent[] = [];
    for await (const e of replay.stream({ service: "s", customer_id: "c", messages: [] }, "k")) out.push(e);
    expect(out).toEqual([{ type: "request.replayed", request_id: "req_1", sequence: 0 }]);
  });

  it("turns error bodies and network failures into GatewayError", async () => {
    const denied = createSuperRouterGateway({ baseUrl: "https://r.test", apiKey: "k", fetch: (async () => Response.json({ error: { code: "insufficient_funds", request_id: "rq" } }, { status: 402 })) as typeof fetch });
    await expect(denied.infer({ service: "s", customer_id: "c", messages: [] }, "k")).rejects.toMatchObject({ code: "insufficient_funds", status: 402, requestId: "rq" });
    const down = createSuperRouterGateway({ baseUrl: "https://r.test", apiKey: "k", fetch: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch });
    await expect(down.infer({ service: "s", customer_id: "c", messages: [] }, "k")).rejects.toMatchObject({ code: "network_error" });
  });

  it("a reply that is not what the API sends is a GatewayError, never a bare SyntaxError or a non-string code", async () => {
    const make = (reply: () => Response) => createSuperRouterGateway({ baseUrl: "https://r.test", apiKey: "k", fetch: (async () => reply()) as typeof fetch });
    const call = { service: "s", customer_id: "c", messages: [] };
    await expect(make(() => new Response("<html>bad gateway</html>", { status: 200 })).infer(call, "k")).rejects.toMatchObject({ code: "bad_response", status: 200 });
    await expect(make(() => Response.json({ error: { code: { x: 1 }, request_id: 7 } }, { status: 400 })).infer(call, "k")).rejects.toMatchObject({ code: "http_error", status: 400, requestId: undefined });
    await expect(make(() => Response.json(null, { status: 500 })).infer(call, "k")).rejects.toMatchObject({ code: "http_error", status: 500 });
    const bad = make(() => new Response("event: output.delta\ndata: {oops\n\n", { status: 200, headers: { "content-type": "text/event-stream" } }));
    await expect((async () => { for await (const _ of bad.stream(call, "k")); })()).rejects.toMatchObject({ code: "bad_response" });
  });
});

const fakeGateway = (events: RouterEvent[], captured: InferenceRequest[] = []): InferenceGateway => ({
  async infer(request) {
    captured.push(request);
    return { id: "r", execution_status: "succeeded", billing_status: "settled", output: { role: "assistant", content: "Hello" }, usage: { status: "confirmed", meters: { input: 10, cached: 4, cache_write: 0, output: 5 } } };
  },
  async *stream(request) {
    captured.push(request);
    yield* events;
  },
});

describe("createSuperRouterProvider", () => {
  it("generates text, maps usage, and uses the model as the service id", async () => {
    const captured: InferenceRequest[] = [];
    const provider = createSuperRouterProvider({ gateway: fakeGateway([], captured), customerId: "cust" });
    const result = await provider.generate(req({ system: "Be brief.", maxOutputTokens: 99999 }));
    expect(result.parts).toEqual([{ type: "text", text: "Hello" }]);
    expect(result.finishReason).toBe("stop");
    expect(result.usage).toEqual({ inputTokens: 14, outputTokens: 5, totalTokens: 19, cachedInputTokens: 4 });
    expect(captured[0]).toMatchObject({ service: "support-chat", customer_id: "cust", max_output_tokens: 99999, messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }] });
  });

  it("warns about dropped non-text parts and ignored tools when tool calling is off", async () => {
    const provider = createSuperRouterProvider({ gateway: fakeGateway([]), customerId: "c", toolCalling: false });
    const withImage: Message = { id: "m", role: "user", parts: [{ type: "text", text: "look" }, { type: "image", source: { kind: "url", url: "https://x/y.png" } }] };
    const result = await provider.generate(req({ messages: [withImage], tools: [{ name: "t", description: "d", parameters: {} }] }));
    expect(result.warnings).toHaveLength(2);
  });

  it("refuses a request with no text to send", async () => {
    const provider = createSuperRouterProvider({ gateway: fakeGateway([]), customerId: "c" });
    await expect(provider.generate(req({ messages: [] }))).rejects.toMatchObject({ kind: "invalid-request" });
  });

  it("streams normalized events", async () => {
    const events: RouterEvent[] = [
      { type: "request.started", request_id: "r", sequence: 1, service_version: 1 },
      { type: "output.delta", request_id: "r", sequence: 2, text: "Hel" },
      { type: "output.delta", request_id: "r", sequence: 3, text: "lo" },
      { type: "request.completed", request_id: "r", sequence: 4, execution_status: "succeeded", billing_status: "settled" },
    ];
    const provider = createSuperRouterProvider({ gateway: fakeGateway(events), customerId: "c" });
    const out: StreamEvent[] = [];
    for await (const e of provider.stream(req())) out.push(e);
    expect(out.map((e) => e.type)).toEqual(["start", "text-delta", "text-delta", "finish"]);
    expect(out.at(-1)).toMatchObject({ type: "finish", finishReason: "stop" });
  });

  it("reports a stream that closes early, and skips what is not an event", async () => {
    const run = async (events: unknown[]) => {
      const provider = createSuperRouterProvider({ gateway: fakeGateway(events as never), customerId: "c" });
      const out: StreamEvent[] = [];
      for await (const e of provider.stream(req())) out.push(e);
      return out;
    };
    const cut = await run([{ type: "output.delta", request_id: "r", sequence: 1, text: "Hel" }]);
    expect(cut.some((e) => e.type === "finish")).toBe(false);
    expect(cut.at(-1)).toMatchObject({ type: "error", error: { kind: "network" } });

    const empty = await run([]);
    expect(empty).toMatchObject([{ type: "error", error: { kind: "network" } }]);

    const odd = await run([null, 5, { type: "output.delta", request_id: "r", sequence: 1, text: "ok" }, { type: "request.completed", request_id: "r", sequence: 2, execution_status: "succeeded", billing_status: "settled" }]);
    expect(odd.map((e) => e.type)).toEqual(["start", "text-delta", "finish"]);
  });

  it("refuses a completed tool call that has no id or name", async () => {
    const provider = createSuperRouterProvider({ gateway: fakeGateway([{ type: "output.tool_call.completed", request_id: "r", sequence: 1, index: 0, arguments: "{}" }] as never), customerId: "c" });
    const out: StreamEvent[] = [];
    for await (const e of provider.stream(req())) out.push(e);
    expect(out.at(-1)).toMatchObject({ type: "error", error: { message: expect.stringContaining("without an id or name") } });
  });

  it("sends a whole number of output tokens between 1 and 1,000,000", async () => {
    const seen: number[] = [];
    const gateway: InferenceGateway = { infer: async () => ({}) as never, stream: async function* (r) { seen.push(r.max_output_tokens!); } };
    for (const wanted of [Number.NaN, 12.7, -5, 1e9, Infinity, undefined, 16000, 128000]) {
      const provider = createSuperRouterProvider({ gateway, customerId: "c" });
      for await (const _ of provider.stream({ ...req(), maxOutputTokens: wanted })) void _;
    }
    expect(seen).toEqual([1024, 12, 1, 1_000_000, 1024, 1024, 16000, 128000]);
  });

  it("refuses to pass a stored request without output off as an answer", async () => {
    const gateway: InferenceGateway = { infer: async () => ({ id: "r0", execution_status: "succeeded", billing_status: "settled", usage: { status: "confirmed" } }), stream: async function* () {} };
    await expect(createSuperRouterProvider({ gateway, customerId: "c" }).generate(req())).rejects.toMatchObject({ kind: "invalid-request" });
  });

  it("maps a failed request to an error finish and gateway errors to AgentError kinds", async () => {
    const failed: RouterEvent[] = [{ type: "request.failed", request_id: "r", sequence: 1, execution_status: "failed", error: { code: "upstream_failed" } }];
    const out: StreamEvent[] = [];
    for await (const e of createSuperRouterProvider({ gateway: fakeGateway(failed), customerId: "c" }).stream(req())) out.push(e);
    expect(out.at(-1)).toMatchObject({ type: "finish", finishReason: "error" });

    const make = (status: number, code = "x"): InferenceGateway => ({ infer: async () => { throw new GatewayError(code, status); }, stream: async function* () { throw new GatewayError(code, status); } });
    const kind = async (status: number) => createSuperRouterProvider({ gateway: make(status), customerId: "c" }).generate(req()).catch((e: AgentError) => e.kind);
    expect(await kind(401)).toBe("auth");
    expect(await kind(429)).toBe("rate-limit");
    expect(await kind(503)).toBe("overloaded");
    expect(await kind(402)).toBe("invalid-request");
    const events: StreamEvent[] = [];
    for await (const e of createSuperRouterProvider({ gateway: make(401), customerId: "c" }).stream(req())) events.push(e);
    expect(events[0]).toMatchObject({ type: "error" });
  });

  it("does not silently treat a replayed key as a fresh answer", async () => {
    const replay: RouterEvent[] = [{ type: "request.replayed", request_id: "r0", sequence: 0 }];
    const out: StreamEvent[] = [];
    for await (const e of createSuperRouterProvider({ gateway: fakeGateway(replay), customerId: "c" }).stream(req())) out.push(e);
    expect(out.at(-1)).toMatchObject({ type: "error" });
  });
});

describe("createSuperRouterProvider tool calling", () => {
  const fake = (events: object[] = [], result?: object) => {
    const seen: Record<string, any>[] = [];
    const gateway: InferenceGateway = {
      async infer(request) {
        seen.push(request);
        return result as never;
      },
      async *stream(request) {
        seen.push(request);
        for (const event of events) yield event as RouterEvent;
      },
    };
    return { seen, provider: createSuperRouterProvider({ gateway, customerId: "c" }) };
  };
  const collect = async (provider: ReturnType<typeof fake>["provider"], request = req()) => {
    const out: StreamEvent[] = [];
    for await (const event of provider.stream(request)) out.push(event);
    return out;
  };
  const ids = { request_id: "r", sequence: 1 };
  const history: Message[] = [
    user("find it"),
    { id: "a", role: "assistant", parts: [{ type: "text", text: "Looking" }, { type: "tool-call", callId: "functions.look:0", name: "look", input: { q: "x" }, status: "done" }] },
    { id: "t", role: "tool", parts: [{ type: "tool-result", callId: "functions.look:0", name: "look", output: { hits: 1 } }] },
  ];

  it("declares tools and images", () => {
    const { capabilities } = fake().provider;
    expect(capabilities.tools).toBe(true);
    expect(capabilities.parallelToolCalls).toBe(true);
    expect(capabilities.images).toBe(true);
  });

  it("sends tools, the active subset, the choice and the tool history", async () => {
    const { seen, provider } = fake([{ type: "request.completed", ...ids, execution_status: "succeeded", billing_status: "settled" }]);
    const tools = [
      { name: "look", description: "Find", parameters: { properties: { q: { type: "string" } } } },
      { name: "hidden", description: "", parameters: { type: "object" } },
    ];
    await collect(provider, req({ messages: history, tools: tools as never, activeTools: ["look"], toolChoice: { type: "tool", name: "look" } }));
    expect(seen[0]!.tools).toEqual([{ name: "look", description: "Find", input_schema: { type: "object", properties: { q: { type: "string" } } } }]);
    expect(seen[0]!.tool_choice).toEqual({ name: "look" });
    expect(seen[0]!.messages).toEqual([
      { role: "user", content: "find it" },
      { role: "assistant", content: "Looking", tool_calls: [{ id: "functions_look_0", name: "look", arguments: '{"q":"x"}' }] },
      { role: "tool", tool_call_id: "functions_look_0", content: '{"hits":1}' },
    ]);
  });

  it("marks a failed tool result and shortens an oversized one", async () => {
    const { seen, provider } = fake([]);
    const failed: Message[] = [
      user("go"),
      { id: "a", role: "assistant", parts: [{ type: "tool-call", callId: "c1", name: "t", input: {}, status: "error" }, { type: "tool-call", callId: "c2", name: "t", input: {}, status: "done" }] },
      { id: "t", role: "tool", parts: [{ type: "tool-result", callId: "c1", name: "t", output: { error: "no" }, failure: "execution-error" }, { type: "tool-result", callId: "c2", name: "t", output: "x".repeat(300_000) }] },
    ];
    await collect(provider, req({ messages: failed }));
    const [first, second] = seen[0]!.messages.slice(2);
    expect(first.is_error).toBe(true);
    expect(second.content.length).toBe(256_000);
    expect(second.content.endsWith("…[truncated]")).toBe(true);
  });

  it("leaves out a call nobody answered and a result nobody asked for", async () => {
    const { seen, provider } = fake([]);
    const broken: Message[] = [
      user("go"),
      { id: "a", role: "assistant", parts: [{ type: "text", text: "Trying" }, { type: "tool-call", callId: "orphan", name: "t", input: {}, status: "pending" }] },
      { id: "t", role: "tool", parts: [{ type: "tool-result", callId: "stray", name: "t", output: 1 }] },
      user("again"),
    ];
    await collect(provider, req({ messages: broken }));
    expect(seen[0]!.messages).toEqual([{ role: "user", content: "go" }, { role: "assistant", content: "Trying" }, { role: "user", content: "again" }]);
  });

  it("sends images it can carry and warns about what it cannot", async () => {
    const { seen, provider } = fake(undefined, { id: "r", execution_status: "succeeded", billing_status: "settled", output: { role: "assistant", content: "ok" }, usage: { status: "confirmed" } });
    const result = await provider.generate(req({ messages: [{ id: "u", role: "user", parts: [
      { type: "text", text: "see" },
      { type: "image", source: { kind: "url", url: "https://e.example/a.png" }, detail: "low" },
      { type: "image", source: { kind: "base64", data: "AAAA" }, mediaType: "image/png" },
      { type: "image", source: { kind: "url", url: "http://e.example/a.png" } },
      { type: "file", source: { kind: "url", url: "https://e.example/a.pdf" }, mediaType: "application/pdf" },
    ] }] }));
    expect(seen[0]!.messages[0].content).toEqual([
      { type: "text", text: "see" },
      { type: "image", url: "https://e.example/a.png", detail: "low" },
      { type: "image", url: "data:image/png;base64,AAAA" },
    ]);
    expect(result.warnings?.[0]).toContain("2 part(s) were dropped");
  });

  it("streams a tool call and finishes with usage", async () => {
    const { provider } = fake([
      { type: "request.started", ...ids, service_version: 1 },
      { type: "output.tool_call.delta", ...ids, index: 0, id: "c1", name: "look", arguments_delta: '{"q"' },
      { type: "output.tool_call.delta", ...ids, index: 0, arguments_delta: ':"x"}' },
      { type: "output.tool_call.completed", ...ids, index: 0, id: "c1", name: "look", arguments: '{"q":"x"}' },
      { type: "request.completed", ...ids, execution_status: "succeeded", billing_status: "settled", finish_reason: "tool_calls", usage: { status: "confirmed", meters: { input: 8, cached: 2, cache_write: 0, output: 5 } } },
    ]);
    const usage = { inputTokens: 10, outputTokens: 5, totalTokens: 15, cachedInputTokens: 2 };
    expect((await collect(provider)).slice(1)).toEqual([
      { type: "tool-call-start", callId: "c1", name: "look" },
      { type: "tool-call-delta", callId: "c1", argsDelta: '{"q"' },
      { type: "tool-call-delta", callId: "c1", argsDelta: ':"x"}' },
      { type: "tool-call-end", callId: "c1", name: "look", input: { q: "x" }, repaired: false },
      { type: "usage", usage },
      { type: "finish", finishReason: "tool-calls", responseId: "r", usage },
    ]);
  });

  it("never ends a call the model was cut off in", async () => {
    const { provider } = fake([
      { type: "output.tool_call.delta", ...ids, index: 0, id: "c1", name: "look", arguments_delta: '{"q"' },
      { type: "request.failed", ...ids, execution_status: "partial", billing_status: "settled", finish_reason: "length" },
    ]);
    const out = await collect(provider);
    expect(out.some((e) => e.type === "tool-call-end")).toBe(false);
    expect(out.at(-1)).toMatchObject({ type: "finish", finishReason: "length" });
  });

  it("reports a failed request as an error even after a tool call began", async () => {
    const { provider } = fake([
      { type: "output.tool_call.delta", ...ids, index: 0, id: "c1", name: "look", arguments_delta: "{" },
      { type: "request.failed", ...ids, execution_status: "unknown", error: { code: "execution_unknown" } },
    ]);
    expect((await collect(provider)).at(-1)).toMatchObject({ type: "finish", finishReason: "error" });
  });

  it("refuses a first tool call delta without an id", async () => {
    const { provider } = fake([{ type: "output.tool_call.delta", ...ids, index: 0, arguments_delta: "{" }]);
    expect((await collect(provider)).at(-1)?.type).toBe("error");
  });

  it("returns tool calls from a non-streaming call", async () => {
    const { provider } = fake(undefined, { id: "r", execution_status: "succeeded", billing_status: "settled", finish_reason: "tool_calls", output: { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "look", arguments: '{"q":"x"}' }] }, usage: { status: "confirmed" } });
    const result = await provider.generate(req());
    expect(result.finishReason).toBe("tool-calls");
    expect(result.parts).toEqual([{ type: "tool-call", callId: "c1", name: "look", input: { q: "x" }, status: "pending" }]);
  });

  it("keeps the old behaviour when tool calling is off", async () => {
    const seen: Record<string, any>[] = [];
    const gateway = { infer: async (r: object) => (seen.push(r), { id: "r", execution_status: "succeeded", billing_status: "settled", output: { role: "assistant", content: "ok" }, usage: { status: "confirmed" } }), stream: async function* () {} } as unknown as InferenceGateway;
    const provider = createSuperRouterProvider({ gateway, customerId: "c", toolCalling: false });
    expect(provider.capabilities.tools).toBe(false);
    const result = await provider.generate(req({ messages: history, tools: [{ name: "look", description: "d", parameters: { type: "object" } }] }));
    expect(seen[0]!.tools).toBeUndefined();
    expect(seen[0]!.messages.every((m: { role: string }) => m.role !== "tool")).toBe(true);
    expect(result.warnings?.join(" ")).toContain("Tools were ignored");
  });

  it("the gateway puts tools on the wire and omits them when there are none", async () => {
    const bodies: any[] = [];
    const gateway = createSuperRouterGateway({ baseUrl: "https://r.test", apiKey: "k", fetch: (async (_u: string, init: RequestInit) => (bodies.push(JSON.parse(init.body as string)), Response.json({}))) as typeof fetch });
    const tools = [{ name: "look", input_schema: { type: "object" } }];
    await gateway.infer({ service: "s", customer_id: "c", messages: [], tools, tool_choice: "auto" } as never, "k1");
    await gateway.infer({ service: "s", customer_id: "c", messages: [] }, "k2");
    expect(bodies[0].input).toEqual({ messages: [], tools, tool_choice: "auto" });
    expect(bodies[1].input).toEqual({ messages: [] });
  });

  it("reads a reply of the wrong shape as an AgentError or a gateway error, never a TypeError", async () => {
    const withBody = (body: unknown) =>
      createSuperRouterGateway({ baseUrl: "https://r.test", apiKey: "k", fetch: (async () => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })) as typeof fetch });
    for (const body of [null, "x", 5, [1], true]) {
      await expect(withBody(body).infer({ service: "s", customer_id: "c", messages: [] }, "k")).rejects.toMatchObject({ code: "bad_response" });
    }
    // Through the provider: a reply with no `usage`, a content that is not text, a calls list that is not a list, a call with no name.
    const via = (result: unknown) =>
      createSuperRouterProvider({ gateway: { infer: async () => result, stream: async function* () {} } as unknown as InferenceGateway, customerId: "c" });
    const ok = { id: "r", execution_status: "succeeded", billing_status: "settled", usage: { status: "confirmed" } };
    const a = await via({ ...ok, output: { role: "assistant", content: { x: 1 }, tool_calls: "nope" }, usage: undefined }).generate(req());
    expect(a.parts).toEqual([{ type: "text", text: "" }]);
    expect(a.usage).toEqual({});
    const b = await via({ ...ok, usage: { status: "confirmed", meters: { input: "5", output: null, cached: -1, cache_write: NaN } }, output: { role: "assistant", content: "hi" } }).generate(req());
    expect(b.usage).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
    for (const bad of ["text", 7]) {
      await expect(via({ ...ok, output: bad }).generate(req())).rejects.toBeInstanceOf(AgentError);
    }
    await expect(via({ ...ok, output: { role: "assistant", content: "", tool_calls: [{ arguments: "{}" }] } }).generate(req())).rejects.toBeInstanceOf(AgentError);
    await expect(via({ ...ok, output: { role: "assistant", content: "", tool_calls: [null] } }).generate(req())).rejects.toBeInstanceOf(AgentError);
  });

  it("a stream frame that is not an object is a gateway error, and an event text that is not text adds nothing", async () => {
    const frames = (body: string) =>
      createSuperRouterGateway({ baseUrl: "https://r.test", apiKey: "k", fetch: (async () => new Response(`event: output.delta\ndata: ${body}\n\n`, { headers: { "Content-Type": "text/event-stream" } })) as typeof fetch });
    for (const bad of ["null", '"abc"', "5", "[1]"]) {
      const it = frames(bad).stream({ service: "s", customer_id: "c", messages: [] }, "k");
      await expect((async () => { for await (const _ of it) { /* drain */ } })()).rejects.toMatchObject({ code: "bad_response" });
    }
    const provider = createSuperRouterProvider({
      gateway: { infer: async () => ({}), stream: async function* () { yield { type: "output.delta", request_id: "r", sequence: 1, text: 5 }; yield { type: "output.delta", request_id: "r", sequence: 2, text: "ok" }; yield { type: "request.completed", request_id: "r", sequence: 3, execution_status: "succeeded", billing_status: "settled" }; } } as unknown as InferenceGateway,
      customerId: "c",
    });
    const events: StreamEvent[] = [];
    for await (const e of provider.stream!(req())) events.push(e);
    expect(events.filter((e) => e.type === "text-delta")).toEqual([{ type: "text-delta", delta: "ok" }]);
    expect(events.some((e) => e.type === "error")).toBe(false);
  });
});
