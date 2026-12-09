import { describe, expect, it } from "vitest";
import type { Message } from "../../content/types.js";
import { userMessage } from "../../content/parts.js";
import { ContextBuilder } from "../../context/builder.js";
import { ToolRegistry } from "../../tools/registry.js";
import { runAgent } from "../../runtime/run.js";
import { initialRunState, reduceRunEvent, type RunEvent } from "../../runtime/events.js";
import type { Transport, TransportRequest } from "../../transport/types.js";
import { createProviderFromProfile, GEMINI_OFFICIAL_PROFILE } from "../profile.js";
import type { NormalizedRequest, StreamEvent } from "../types.js";
import { toChatMessages, toResponsesInput } from "../openai/map-in.js";
import { toAnthropicMessages } from "../anthropic/map-in.js";
import { createDirectTransport } from "../../transport/direct.js";
import { createGeminiProvider } from "./adapter.js";
import { buildGeminiRequest, LOCAL_ID_PREFIX, toGeminiContents } from "./map-in.js";
import { finishFromGemini, partsFromGemini, usageFromGemini } from "./map-out.js";
import { streamGemini } from "./stream.js";
import type { GeminiResponse } from "./wire.js";

const msg = (role: Message["role"], parts: Message["parts"], id = `${role}-1`): Message => ({ id, role, parts });

const baseReq = (over: Partial<NormalizedRequest> = {}): NormalizedRequest => ({
  model: "gemini-4-hydrogen",
  messages: [msg("user", [{ type: "text", text: "hi" }])],
  ...over,
});

const sse = (...chunks: unknown[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      for (const c of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\r\n\r\n`));
      controller.close();
    },
  });

const collect = async (it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> => {
  const out: StreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
};

/** Replies in order; a reply that is a ReadableStream is sent as SSE. */
function mockTransport(replies: unknown[]): Transport & { sent: TransportRequest[] } {
  const sent: TransportRequest[] = [];
  let i = 0;
  return {
    kind: "custom",
    credentialSafe: true,
    sent,
    async fetch(req: TransportRequest): Promise<Response> {
      sent.push(req);
      const reply = replies[Math.min(i, replies.length - 1)];
      i += 1;
      if (reply instanceof ReadableStream) return new Response(reply, { status: 200, headers: { "content-type": "text/event-stream" } });
      return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
    },
  };
}

const textReply = (text: string): GeminiResponse => ({
  candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 },
  modelVersion: "gemini-4-hydrogen",
  responseId: "resp_1",
});

describe("toGeminiContents", () => {
  it("maps roles to user/model and puts tool results in a user turn as functionResponse", () => {
    const out = toGeminiContents([
      msg("user", [{ type: "text", text: "price?" }]),
      msg("assistant", [{ type: "tool-call", callId: "c1", name: "getPrice", input: { s: "SUI" }, status: "done", signature: "sig-1" }]),
      msg("tool", [{ type: "tool-result", callId: "c1", name: "getPrice", output: { price: 3 } }], "tool-1"),
    ]);
    expect(out).toEqual([
      { role: "user", parts: [{ text: "price?" }] },
      { role: "model", parts: [{ functionCall: { name: "getPrice", args: { s: "SUI" }, id: "c1" }, thoughtSignature: "sig-1" }] },
      { role: "user", parts: [{ functionResponse: { name: "getPrice", response: { price: 3 }, id: "c1" } }] },
    ]);
  });

  it("never sends a locally minted call id back", () => {
    const callId = `${LOCAL_ID_PREFIX}abc`;
    const out = toGeminiContents([
      msg("assistant", [{ type: "tool-call", callId, name: "x", input: {}, status: "done" }]),
      msg("tool", [{ type: "tool-result", callId, name: "x", output: "ok" }], "tool-1"),
    ]);
    expect(out[0]!.parts[0]!.functionCall).toEqual({ name: "x", args: {} });
    expect(out[1]!.parts[0]!.functionResponse).toEqual({ name: "x", response: { output: "ok" } });
  });

  it("wraps a failed result as { error }", () => {
    const out = toGeminiContents([
      msg("assistant", [{ type: "tool-call", callId: "c1", name: "x", input: {}, status: "error" }]),
      msg("tool", [{ type: "tool-result", callId: "c1", name: "x", output: { message: "boom" }, failure: "execution-error" }], "t"),
    ]);
    expect(out[1]!.parts[0]!.functionResponse!.response).toEqual({ error: { message: "boom" } });
  });

  it("drops a call without a result and a result without a call (thread-poison guard)", () => {
    const out = toGeminiContents([
      msg("assistant", [
        { type: "text", text: "checking" },
        { type: "tool-call", callId: "orphan", name: "x", input: {}, status: "pending" },
      ]),
      msg("tool", [{ type: "tool-result", callId: "ghost", name: "y", output: 1 }], "t"),
    ]);
    expect(out).toEqual([{ role: "model", parts: [{ text: "checking" }] }]);
  });

  it("drops the siblings of a pruned signed call so no surviving call lacks the batch's signature", () => {
    const call = (callId: string, signature?: string) => ({ type: "tool-call" as const, callId, name: "f", input: {}, status: "done" as const, ...(signature ? { signature } : {}) });
    const out = toGeminiContents([
      // The first (signed) call of the parallel step never got a result; its sibling did.
      msg("assistant", [call("a", "sig-a"), call("b")]),
      msg("tool", [{ type: "tool-result", callId: "b", name: "f", output: 1 }], "t"),
      // A complete parallel step is untouched.
      msg("assistant", [call("c", "sig-c"), call("d")], "assistant-2"),
      msg("tool", [
        { type: "tool-result", callId: "c", name: "f", output: 2 },
        { type: "tool-result", callId: "d", name: "f", output: 3 },
      ], "t2"),
    ]);
    expect(out.map((c) => c.parts.map((p) => (p.functionCall ? `call:${p.functionCall.id}` : `result:${p.functionResponse!.id}`)))).toEqual([
      ["call:c", "call:d"],
      ["result:c", "result:d"],
    ]);
    expect(out[0]!.parts[0]!.thoughtSignature).toBe("sig-c");
  });

  it("keeps a signature-only empty text part, and other providers do not send it", () => {
    const parts = [{ type: "text" as const, text: "", signature: "end" }, { type: "text" as const, text: "hi" }];
    expect(toGeminiContents([msg("assistant", parts)])[0]!.parts).toEqual([{ text: "", thoughtSignature: "end" }, { text: "hi" }]);
    const history = [msg("user", [{ type: "text", text: "q" }]), msg("assistant", parts)];
    for (const wire of [toResponsesInput(history), toChatMessages(history), toAnthropicMessages(history)]) {
      expect(JSON.stringify(wire)).not.toMatch(/"text":""/);
    }
  });

  it("replays a thought only with its signature, and maps media", () => {
    const out = toGeminiContents(
      [
        msg("assistant", [
          { type: "reasoning", text: "display only" },
          { type: "reasoning", text: "kept", signature: "s" },
          { type: "text", text: "answer" },
        ]),
        msg("user", [
          { type: "image", source: { kind: "base64", data: "AAA" }, mediaType: "image/jpeg" },
          { type: "file", source: { kind: "url", url: "https://x/doc.pdf" }, mediaType: "application/pdf" },
          { type: "file", source: { kind: "providerFile", id: "file-1", provider: "openai" }, mediaType: "application/pdf", filename: "a.pdf" },
        ]),
      ],
      "gemini",
    );
    expect(out[0]!.parts).toEqual([{ text: "kept", thought: true, thoughtSignature: "s" }, { text: "answer" }]);
    expect(out[1]!.parts[0]).toEqual({ inlineData: { mimeType: "image/jpeg", data: "AAA" } });
    expect(out[1]!.parts[1]).toEqual({ fileData: { fileUri: "https://x/doc.pdf", mimeType: "application/pdf" } });
    expect(out[1]!.parts[2]!.text).toContain("unavailable");
  });
});

describe("buildGeminiRequest", () => {
  const tools = [
    { name: "a", description: "A", parameters: { type: "object", properties: { q: { type: ["string", "number"] } } } },
    { name: "b", description: "B", parameters: { type: "object" } },
  ];

  it("hoists system text into systemInstruction and declares tools with full JSON Schema", () => {
    const out = buildGeminiRequest(
      baseReq({ system: "Be brief.", messages: [msg("system", [{ type: "text", text: "Extra." }]), msg("user", [{ type: "text", text: "hi" }])], tools }),
    );
    expect(out.systemInstruction).toEqual({ parts: [{ text: "Be brief.\n\nExtra." }] });
    expect(out.contents).toEqual([{ role: "user", parts: [{ text: "hi" }] }]);
    expect(out.tools).toEqual([
      {
        functionDeclarations: [
          { name: "a", description: "A", parametersJsonSchema: tools[0]!.parameters },
          { name: "b", description: "B", parametersJsonSchema: tools[1]!.parameters },
        ],
      },
    ]);
    expect(out.toolConfig).toBeUndefined();
  });

  it("maps tool choice and narrows by activeTools", () => {
    expect(buildGeminiRequest(baseReq({ tools, toolChoice: { type: "required" } })).toolConfig).toEqual({ functionCallingConfig: { mode: "ANY" } });
    expect(buildGeminiRequest(baseReq({ tools, toolChoice: { type: "tool", name: "b" } })).toolConfig).toEqual({
      functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["b"] },
    });
    expect(buildGeminiRequest(baseReq({ tools, activeTools: [] })).toolConfig).toEqual({ functionCallingConfig: { mode: "NONE" } });
    expect(buildGeminiRequest(baseReq({ tools, activeTools: ["a"] })).toolConfig).toEqual({
      functionCallingConfig: { mode: "ANY", allowedFunctionNames: ["a"] },
    });
    const three = [...tools, { name: "c", description: "C", parameters: { type: "object" } }];
    const narrowed = buildGeminiRequest(baseReq({ tools: three, activeTools: ["a", "c"] }));
    expect((narrowed.tools![0] as { functionDeclarations: { name: string }[] }).functionDeclarations.map((d) => d.name)).toEqual(["a", "c"]);
  });

  it("appends provider-hosted tools in Gemini's { name: config } shape", () => {
    const out = buildGeminiRequest(baseReq({ providerTools: { gemini: [{ type: "google_search" }], openai: [{ type: "web_search" }] } }));
    expect(out.tools).toEqual([{ google_search: {} }]);
  });

  it("maps generation settings, JSON output and thinking per model generation", () => {
    const out = buildGeminiRequest(
      baseReq({
        maxOutputTokens: 500,
        temperature: 0.2,
        topP: 0.9,
        stopSequences: ["END"],
        responseFormat: { type: "json_schema", name: "r", schema: { type: "object" } },
        reasoning: { effort: "low", summary: "auto" },
      }),
    );
    expect(out.generationConfig).toEqual({
      maxOutputTokens: 500,
      temperature: 0.2,
      topP: 0.9,
      stopSequences: ["END"],
      responseMimeType: "application/json",
      responseJsonSchema: { type: "object" },
      thinkingConfig: { includeThoughts: true, thinkingLevel: "low" },
    });
  });

  it("sends effort as thinkingLevel unchanged, whatever the model, and never thinkingBudget", () => {
    // Which model takes which level is the router's knowledge, not the adapter's.
    for (const model of ["gemini-4-hydrogen", "gemini-4-carbon", "gemini-3.6-flash", "some-future-model"]) {
      for (const effort of ["minimal", "low", "medium", "high"] as const) {
        const out = buildGeminiRequest(baseReq({ model, reasoning: { effort } }));
        expect(out.generationConfig).toEqual({ thinkingConfig: { thinkingLevel: effort } });
      }
    }
    expect(JSON.stringify(buildGeminiRequest(baseReq({ reasoning: { effort: "high" } })))).not.toContain("thinkingBudget");
  });

  it("sends a signed text part back exactly as received, empty text included", () => {
    const out = toGeminiContents([
      msg("assistant", [
        { type: "text", text: "Answer." },
        { type: "text", text: "", signature: "tail-sig" },
      ]),
    ]);
    expect(out[0]!.parts).toEqual([{ text: "Answer." }, { text: "", thoughtSignature: "tail-sig" }]);
  });

  it("merges providerOptions, generationConfig one level deep", () => {
    const out = buildGeminiRequest(
      baseReq({ temperature: 1, providerOptions: { gemini: { generationConfig: { seed: 7 }, safetySettings: [] } } }),
    );
    expect(out.generationConfig).toEqual({ temperature: 1, seed: 7 });
    expect(out.safetySettings).toEqual([]);
  });
});

describe("partsFromGemini / finish / usage", () => {
  it("keeps thoughts, text, the call's signature, and mints an id when Gemini sent none", () => {
    const parts = partsFromGemini({
      candidates: [
        {
          content: {
            parts: [
              { text: "thinking…", thought: true },
              { text: "Let me check." },
              { functionCall: { name: "getPrice", args: { s: "SUI" } }, thoughtSignature: "sig-9" },
            ],
          },
          finishReason: "STOP",
          groundingMetadata: { webSearchQueries: ["sui price"] },
        },
      ],
    });
    expect(parts[0]).toEqual({ type: "reasoning", text: "thinking…" });
    expect(parts[1]).toEqual({ type: "text", text: "Let me check." });
    expect(parts[2]).toMatchObject({ type: "tool-call", name: "getPrice", input: { s: "SUI" }, signature: "sig-9", status: "pending" });
    expect((parts[2] as { callId: string }).callId.startsWith(LOCAL_ID_PREFIX)).toBe(true);
    expect(parts[3]).toMatchObject({ type: "artifact", kind: "provider-tool:grounding" });
  });

  it("keeps a signature on a text part, even an empty one", () => {
    const parts = partsFromGemini({
      candidates: [{ content: { parts: [{ text: "Hi.", thoughtSignature: "s1" }, { text: "", thoughtSignature: "s2" }] }, finishReason: "STOP" }],
    });
    expect(parts).toEqual([
      { type: "text", text: "Hi.", signature: "s1" },
      { type: "text", text: "", signature: "s2" },
    ]);
  });

  it("refuses a call without a name", () => {
    expect(() => partsFromGemini({ candidates: [{ content: { parts: [{ functionCall: { name: "" } }] } }] })).toThrow(/without a name/);
  });

  it("maps finish reasons", () => {
    expect(finishFromGemini("STOP", false)).toBe("stop");
    expect(finishFromGemini("STOP", true)).toBe("tool-calls");
    expect(finishFromGemini("MAX_TOKENS", false)).toBe("length");
    expect(finishFromGemini("SAFETY", false)).toBe("content-filter");
    expect(finishFromGemini("MALFORMED_FUNCTION_CALL", false)).toBe("error");
    expect(finishFromGemini(undefined, false, true)).toBe("content-filter");
  });

  it("counts thought tokens as output and as reasoning", () => {
    expect(
      usageFromGemini({ promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 20, cachedContentTokenCount: 4, totalTokenCount: 35 }),
    ).toEqual({ inputTokens: 10, outputTokens: 25, totalTokens: 35, cachedInputTokens: 4, reasoningTokens: 20 });
    expect(usageFromGemini(undefined)).toEqual({});
  });
});

describe("streamGemini", () => {
  it("turns whole-response frames into deltas and a finish", async () => {
    const events = await collect(
      streamGemini(
        sse(
          { candidates: [{ content: { parts: [{ text: "plan", thought: true }] } }], responseId: "r1", modelVersion: "gemini-4-hydrogen" },
          { candidates: [{ content: { parts: [{ text: "Hel" }] } }] },
          { candidates: [{ content: { parts: [{ text: "lo" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 } },
        ),
      ),
    );
    expect(events).toEqual([
      { type: "start", responseId: "r1", modelId: "gemini-4-hydrogen" },
      { type: "reasoning-delta", delta: "plan" },
      { type: "text-delta", delta: "Hel" },
      { type: "text-delta", delta: "lo" },
      { type: "usage", usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } },
      { type: "finish", finishReason: "stop", responseId: "r1", usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } },
    ]);
  });

  it("emits a whole function call with its signature and finishes as tool-calls", async () => {
    const events = await collect(
      streamGemini(sse({ candidates: [{ content: { parts: [{ functionCall: { name: "f", args: { a: 1 }, id: "call-1" }, thoughtSignature: "s1" }] }, finishReason: "STOP" }] })),
    );
    expect(events.map((e) => e.type)).toEqual(["start", "tool-call-start", "tool-call-delta", "tool-call-end", "usage", "finish"]);
    expect(events[3]).toEqual({ type: "tool-call-end", callId: "call-1", name: "f", input: { a: 1 }, signature: "s1" });
    expect(events.at(-1)).toMatchObject({ finishReason: "tool-calls" });
  });

  it("emits a signature that arrives on an empty-text part at the end", async () => {
    const events = await collect(
      streamGemini(
        sse(
          { candidates: [{ content: { parts: [{ text: "Done." }] } }] },
          { candidates: [{ content: { parts: [{ text: "", thoughtSignature: "end-sig" }] }, finishReason: "STOP" }] },
        ),
      ),
    );
    expect(events.filter((e) => e.type === "text-delta")).toEqual([
      { type: "text-delta", delta: "Done." },
      { type: "text-delta", delta: "", signature: "end-sig" },
    ]);
  });

  it("reassembles an event split mid-frame across network chunks", async () => {
    const frame = (text: string) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, ...(text === "lo" ? { finishReason: "STOP" } : {}) }] })}



`;
    const whole = frame("Hel") + frame("lo");
    const cut = whole.indexOf("Hel") + 1; // inside the first frame's JSON
    const cut2 = whole.length - 3; // inside the second frame's terminator
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (const piece of [whole.slice(0, cut), whole.slice(cut, cut2), whole.slice(cut2)]) c.enqueue(encoder.encode(piece));
        c.close();
      },
    });
    const events = await collect(streamGemini(body));
    expect(events.filter((e) => e.type === "text-delta")).toEqual([
      { type: "text-delta", delta: "Hel" },
      { type: "text-delta", delta: "lo" },
    ]);
    expect(events.at(-1)).toMatchObject({ type: "finish", finishReason: "stop" });
  });

  it("finishes as content-filter when the prompt is blocked", async () => {
    const events = await collect(streamGemini(sse({ promptFeedback: { blockReason: "SAFETY" } })));
    expect(events.at(-1)).toMatchObject({ type: "finish", finishReason: "content-filter" });
  });

  it("reports an error frame, skips frames that are not objects, and fails a stream with no finish", async () => {
    const err = await collect(streamGemini(sse(null, 5, { error: { message: "quota", status: "RESOURCE_EXHAUSTED" } })));
    expect(err).toEqual([{ type: "error", error: { message: "quota", code: "RESOURCE_EXHAUSTED" } }]);
    await expect(collect(streamGemini(sse({ candidates: [{ content: { parts: [{ text: "cut" }] } }] })))).rejects.toThrow(/before it finished/);
  });
});

describe("createGeminiProvider", () => {
  it("posts to :generateContent and :streamGenerateContent?alt=sse", async () => {
    const transport = mockTransport([textReply("hi"), sse({ candidates: [{ content: { parts: [{ text: "yo" }] }, finishReason: "STOP" }] })]);
    const provider = createGeminiProvider({ transport });
    const result = await provider.generate(baseReq());
    expect(result).toMatchObject({ parts: [{ type: "text", text: "hi" }], finishReason: "stop", responseId: "resp_1", modelId: "gemini-4-hydrogen" });
    expect(transport.sent[0]).toMatchObject({ provider: "gemini", path: "/models/gemini-4-hydrogen:generateContent", method: "POST" });

    const events = await collect(provider.stream(baseReq({ model: "models/gemini-4-neon" })));
    expect(events.at(-1)).toMatchObject({ type: "finish", finishReason: "stop" });
    expect(transport.sent[1]).toMatchObject({ path: "/models/gemini-4-neon:streamGenerateContent", stream: true, query: { alt: "sse" } });
  });

  it("lists models from GET /models, every page, keeping only generateContent models", async () => {
    const transport = mockTransport([
      {
        models: [
          {
            name: "models/gemini-4-hydrogen",
            displayName: "Gemini 4 Hydrogen",
            inputTokenLimit: 1048576,
            outputTokenLimit: 65536,
            supportedGenerationMethods: ["generateContent", "countTokens"],
            thinking: true,
          },
          { name: "models/text-embedding", supportedGenerationMethods: ["embedContent"] },
        ],
        nextPageToken: "p2",
      },
      { models: [{ name: "models/gemini-3.8-flash", supportedGenerationMethods: ["generateContent"] }, { displayName: "no name" }] },
    ]);
    const models = await createGeminiProvider({ transport }).listModels!();
    expect(models).toEqual([
      { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", contextWindow: 1048576, maxOutputTokens: 65536, supports: { reasoning: true } },
      { id: "gemini-3.8-flash" },
    ]);
    expect(transport.sent.map((r) => [r.method, r.path, r.query])).toEqual([
      ["GET", "/models", { pageSize: 1000 }],
      ["GET", "/models", { pageSize: 1000, pageToken: "p2" }],
    ]);
  });

  it("throws when the model list cannot be read, with no built-in list to fall back to", async () => {
    const refused: Transport = {
      kind: "custom",
      credentialSafe: true,
      fetch: async () => new Response(JSON.stringify({ error: { message: 'Path "/models" is not allowed for gemini.' } }), { status: 403 }),
    };
    await expect(createGeminiProvider({ transport: refused, retry: { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 } }).listModels!()).rejects.toThrow(/not allowed/);
    // A host's own list is used as given, without a call.
    const own = [{ id: "my-model" }];
    expect(await createGeminiProvider({ transport: refused, models: own }).listModels!()).toBe(own);
  });

  it("throws instead of truncating a model list that never ends, and gives each page its own timeout", async () => {
    const signals: (AbortSignal | undefined)[] = [];
    let n = 0;
    const endless: Transport = {
      kind: "custom",
      credentialSafe: true,
      fetch: async (req) => {
        signals.push(req.signal);
        n += 1;
        return new Response(JSON.stringify({ models: [{ name: `models/m${n}`, supportedGenerationMethods: ["generateContent"] }], nextPageToken: `p${n}` }), { status: 200 });
      },
    };
    await expect(createGeminiProvider({ transport: endless }).listModels!()).rejects.toThrow(/truncated/);
    expect(signals.length).toBe(20);
    expect(new Set(signals).size).toBe(20);
  });

  it("maps Gemini's error bodies: a 400 bad key is auth, an oversized prompt is context-length", async () => {
    const failing = (body: unknown): Transport => ({
      kind: "custom",
      credentialSafe: true,
      fetch: async () => new Response(JSON.stringify(body), { status: 400 }),
    });
    const kindOf = async (body: unknown) => {
      const err = await createGeminiProvider({ transport: failing(body) }).generate(baseReq()).catch((e: unknown) => e);
      return (err as { kind?: string }).kind;
    };
    expect(
      await kindOf({ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT", details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" }] } }),
    ).toBe("auth");
    expect(await kindOf({ error: { code: 400, message: "Bad", status: "API_KEY_INVALID" } })).toBe("auth");
    expect(
      await kindOf({ error: { code: 400, message: "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).", status: "INVALID_ARGUMENT" } }),
    ).toBe("context-length");
    expect(await kindOf({ error: { code: 400, message: "Unknown field.", status: "INVALID_ARGUMENT" } })).toBe("invalid-request");
  });

  it("refuses a model id that would change the path, and background mode", async () => {
    const provider = createGeminiProvider({ transport: mockTransport([textReply("x")]) });
    await expect(provider.generate(baseReq({ model: "../files" }))).rejects.toThrow(/not a valid Gemini model id/);
    await expect(provider.generate(baseReq({ background: true }))).rejects.toThrow(/no background mode/);
  });

  it("sends the key as x-goog-api-key through the direct transport", async () => {
    const seen: { url: string; headers: Record<string, string> }[] = [];
    const transport = createDirectTransport({
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: "direct-key",
      authStyle: "x-goog-api-key",
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen.push({ url, headers: init.headers as Record<string, string> });
        return new Response(JSON.stringify(textReply("hi")), { status: 200 });
      }) as never,
    });
    await createGeminiProvider({ transport }).generate(baseReq());
    expect(seen[0]!.headers["x-goog-api-key"]).toBe("direct-key");
    expect(seen[0]!.headers.authorization).toBeUndefined();
    expect(seen[0]!.url).not.toContain("key=");
  });

  it("is reachable from the official profile", () => {
    const provider = createProviderFromProfile(GEMINI_OFFICIAL_PROFILE, mockTransport([]));
    expect(provider.id).toBe("gemini");
    expect(provider.capabilities.strictJsonSchema).toBe(false);
  });

  it("runs a streamed tool loop and replays the call's thought signature on the next request", async () => {
    const transport = mockTransport([
      sse({
        candidates: [{ content: { parts: [{ functionCall: { name: "echo", args: { value: "ping" } }, thoughtSignature: "sig-loop" }] }, finishReason: "STOP" }],
      }),
      sse({ candidates: [{ content: { parts: [{ text: "done" }] }, finishReason: "STOP" }] }),
    ]);
    const provider = createGeminiProvider({ transport });
    const registry = new ToolRegistry().register(
      {
        name: "echo",
        description: "Echo.",
        inputSchema: { type: "object" },
        execute: (input) => ({ output: { echoed: (input as { value?: string })?.value ?? null } }),
      },
      ["observer"],
    );

    const events: RunEvent[] = [];
    for await (const e of runAgent([userMessage("echo ping")], {
      provider,
      model: "gemini-4-hydrogen",
      contextBuilder: new ContextBuilder({ identity: "Test.", contextWindow: 32_000 }),
      tools: registry,
      toolResolution: { presets: ["observer"] },
      mode: "stream",
    })) {
      events.push(e);
    }

    const result = events.find((e) => e.type === "tool-result") as Extract<RunEvent, { type: "tool-result" }>;
    expect(result.output).toEqual({ echoed: "ping" });

    const second = transport.sent[1]!.body as { contents: { role: string; parts: Record<string, unknown>[] }[] };
    const call = second.contents.flatMap((c) => c.parts).find((p) => p.functionCall);
    const answer = second.contents.find((c) => c.parts.some((p) => p.functionResponse));
    expect(call).toMatchObject({ functionCall: { name: "echo", args: { value: "ping" } }, thoughtSignature: "sig-loop" });
    // A minted id stays local: neither the call nor its answer carries one.
    expect((call!.functionCall as { id?: string }).id).toBeUndefined();
    expect(answer).toMatchObject({ role: "user", parts: [{ functionResponse: { name: "echo", response: { echoed: "ping" } } }] });
    expect(events.at(-1)).toMatchObject({ type: "run-finish", finishReason: "stop" });
  });

  it("keeps unsigned text out of a signed part when the run commits its message", async () => {
    const transport = mockTransport([
      sse({
        candidates: [
          { content: { parts: [{ text: "A", thoughtSignature: "sig-a" }, { text: "B" }, { functionCall: { name: "echo", args: { value: "x" } } }] }, finishReason: "STOP" },
        ],
      }),
      sse({ candidates: [{ content: { parts: [{ text: "done" }] }, finishReason: "STOP" }] }),
    ]);
    const registry = new ToolRegistry().register(
      { name: "echo", description: "Echo.", inputSchema: { type: "object" }, execute: () => ({ output: { ok: true } }) },
      ["observer"],
    );
    for await (const _ of runAgent([userMessage("go")], {
      provider: createGeminiProvider({ transport }),
      model: "gemini-4-hydrogen",
      contextBuilder: new ContextBuilder({ identity: "Test.", contextWindow: 32_000 }),
      tools: registry,
      toolResolution: { presets: ["observer"] },
      mode: "stream",
    })) {
      /* drain */
    }
    const second = transport.sent[1]!.body as { contents: { role: string; parts: Record<string, unknown>[] }[] };
    const model = second.contents.find((c) => c.role === "model")!;
    expect(model.parts.slice(0, 2)).toEqual([{ text: "A", thoughtSignature: "sig-a" }, { text: "B" }]);
  });

  it("replays parallel calls as Gemini 4 sends them: ids echoed, signature on the first only, calls before results", async () => {
    const transport = mockTransport([
      sse(
        { candidates: [{ content: { parts: [{ text: "Checking both." }] } }] },
        {
          candidates: [
            {
              content: {
                parts: [
                  { functionCall: { name: "echo", args: { value: "a" }, id: "fc-1" }, thoughtSignature: "first-only" },
                  { functionCall: { name: "echo", args: { value: "b" }, id: "fc-2" } },
                ],
              },
              finishReason: "STOP",
            },
          ],
        },
      ),
      sse(
        { candidates: [{ content: { parts: [{ text: "Both echoed." }] } }] },
        { candidates: [{ content: { parts: [{ text: "", thoughtSignature: "tail" }] }, finishReason: "STOP" }] },
      ),
      sse({ candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }] }),
    ]);
    const provider = createGeminiProvider({ transport });
    const registry = new ToolRegistry().register(
      { name: "echo", description: "Echo.", inputSchema: { type: "object" }, execute: (input) => ({ output: { echoed: (input as { value: string }).value } }) },
      ["observer"],
    );
    const run = async (history: Message[]) => {
      const events: RunEvent[] = [];
      for await (const e of runAgent(history, {
        provider,
        model: "gemini-4-hydrogen",
        contextBuilder: new ContextBuilder({ identity: "Test.", contextWindow: 32_000 }),
        tools: registry,
        toolResolution: { presets: ["observer"] },
        mode: "stream",
      })) {
        events.push(e);
      }
      return events;
    };

    const events = await run([userMessage("echo a and b")]);
    const second = transport.sent[1]!.body as { contents: { role: string; parts: Record<string, unknown>[] }[] };
    expect(second.contents.slice(1)).toEqual([
      {
        role: "model",
        parts: [
          { text: "Checking both." },
          { functionCall: { name: "echo", args: { value: "a" }, id: "fc-1" }, thoughtSignature: "first-only" },
          { functionCall: { name: "echo", args: { value: "b" }, id: "fc-2" } },
        ],
      },
      {
        role: "user",
        parts: [
          { functionResponse: { name: "echo", response: { echoed: "a" }, id: "fc-1" } },
          { functionResponse: { name: "echo", response: { echoed: "b" }, id: "fc-2" } },
        ],
      },
    ]);

    // What the client commits is the canonical reducer's parts: every signature must survive it.
    const committed = events.reduce(reduceRunEvent, initialRunState("r", "stream")).parts;
    expect(committed).toContainEqual(expect.objectContaining({ type: "tool-call", callId: "fc-1", signature: "first-only" }));
    expect(committed).toContainEqual({ type: "text", text: "Both echoed." });
    expect(committed).toContainEqual({ type: "text", text: "", signature: "tail" });

    // Replayed from that committed message on the next turn, the signatures go back.
    await run([userMessage("echo a and b"), msg("assistant", committed, "a1"), userMessage("thanks")]);
    const third = transport.sent[2]!.body as { contents: { role: string; parts: Record<string, unknown>[] }[] };
    const sentParts = third.contents.flatMap((c) => c.parts);
    expect(sentParts).toContainEqual({ text: "", thoughtSignature: "tail" });
    expect(sentParts).toContainEqual({ functionCall: { name: "echo", args: { value: "a" }, id: "fc-1" }, thoughtSignature: "first-only" });
  });
});
