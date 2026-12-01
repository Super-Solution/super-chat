import { describe, expect, it } from "vitest";
import { streamAnthropic } from "./anthropic/stream.js";
import { streamChat, streamResponses } from "./openai/stream.js";
import type { StreamEvent } from "./types.js";

/** Compatible servers send frames the vendors never do. The turn must end with what arrived, not a TypeError. */
const body = (...frames: string[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      for (const f of frames) controller.enqueue(encoder.encode(f));
      controller.close();
    },
  });
const data = (v: unknown, event?: string): string => `${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(v)}\n\n`;
const collect = async (it: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> => {
  const out: StreamEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
};
const types = (events: StreamEvent[]): string[] => events.map((e) => e.type);

describe("Anthropic stream with frames that are not whole events", () => {
  it("skips a frame that is not an object", async () => {
    const events = await collect(
      streamAnthropic(
        body(
          data(null),
          data(5),
          data({ type: "message_start", message: { id: "m", model: "c", usage: { input_tokens: 2 } } }),
          data({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } }),
          data({ type: "message_stop" }),
        ),
      ),
    );
    expect(types(events)).toEqual(["start", "text-delta", "usage", "finish"]);
  });
  it("tolerates a message_start with no message, a block start or delta with no body, a message_delta with no delta", async () => {
    const events = await collect(
      streamAnthropic(
        body(
          data({ type: "message_start" }),
          data({ type: "content_block_start", index: 0 }),
          data({ type: "content_block_delta", index: 0 }),
          data({ type: "message_delta", usage: { output_tokens: 3 } }),
          data({ type: "message_stop" }),
        ),
      ),
    );
    expect(types(events)).toEqual(["start", "usage", "finish"]);
  });
  it("reports an error event that has no error object", async () => {
    const events = await collect(streamAnthropic(body(data({ type: "error" }))));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error" });
    expect(String((events[0] as { error: Error }).error.message)).toBe("Stream error");
  });
});

describe("OpenAI streams with frames that are not whole events", () => {
  it("Chat Completions skips a frame that is not an object", async () => {
    const events = await collect(
      streamChat(body(data(null), data({ id: "c", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] }), "data: [DONE]\n\n")),
    );
    expect(types(events)).toEqual(["start", "text-delta", "finish"]);
  });
  it("Responses skips a frame that is not an object, and a completed response with no output still finishes", async () => {
    const events = await collect(
      streamResponses(body(data(null), data({ type: "response.completed", response: { id: "r", model: "m", status: "completed" } }))),
    );
    expect(types(events)).toEqual(["usage", "finish"]);
    expect(events[1]).toMatchObject({ finishReason: "stop" });
  });
});

describe("a stream that is cut off", () => {
  const cut = async (events: AsyncIterable<StreamEvent>): Promise<{ events: StreamEvent[]; error: unknown }> => {
    const out: StreamEvent[] = [];
    try {
      for await (const e of events) out.push(e);
    } catch (error) {
      return { events: out, error };
    }
    return { events: out, error: undefined };
  };

  it("Anthropic without message_stop is an error, not a finished answer", async () => {
    const r = await cut(
      streamAnthropic(
        body(
          data({ type: "message_start", message: { id: "m", model: "c", usage: { input_tokens: 2 } } }),
          data({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
          data({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello wor" } }),
        ),
      ),
    );
    expect(types(r.events)).toContain("text-delta");
    expect(types(r.events)).not.toContain("finish");
    expect(r.error).toMatchObject({ kind: "network", retryable: true, provider: "anthropic" });
  });

  it("Chat Completions without a finish_reason or [DONE] is an error", async () => {
    const r = await cut(streamChat(body(data({ id: "c", choices: [{ index: 0, delta: { content: "Hello wor" } }] }))));
    expect(types(r.events)).not.toContain("finish");
    expect(r.error).toMatchObject({ kind: "network", provider: "openai" });
  });

  it("Chat Completions that says [DONE] without a finish_reason still ends, as compatible servers do", async () => {
    const r = await cut(streamChat(body(data({ id: "c", choices: [{ index: 0, delta: { content: "ok" } }] }), "data: [DONE]\n\n")));
    expect(r.error).toBeUndefined();
    expect(r.events.at(-1)).toMatchObject({ type: "finish", finishReason: "stop" });
  });

  it("Responses without a terminal event is an error", async () => {
    const r = await cut(
      streamResponses(
        body(
          data({ type: "response.created", response: { id: "r", model: "m" } }),
          data({ type: "response.output_text.delta", item_id: "i", delta: "Hello wor" }),
        ),
      ),
    );
    expect(types(r.events)).not.toContain("finish");
    expect(r.error).toMatchObject({ kind: "network", provider: "openai" });
  });
});

describe("frames whose fields have the wrong type", () => {
  it("Responses: a delta that is not text is dropped, a call with no id or name ends the turn with an error event", async () => {
    const events = await collect(
      streamResponses(
        body(
          data({ type: "response.output_text.delta", delta: 7 }),
          data({ type: "response.output_text.delta", delta: ["x"] }),
          data({ type: "response.output_text.delta", delta: "ok" }),
          data({ type: "response.output_item.added", item: { type: "function_call", name: "lookup" } }),
          data({ type: "response.completed", response: { id: 5, usage: { input_tokens: -1, output_tokens: 1.5, total_tokens: 3 } } }),
        ),
      ),
    );
    expect(events).toEqual([
      { type: "text-delta", delta: "ok" },
      { type: "error", error: { message: "The model sent a tool call without an id or a name.", code: "invalid_upstream_event" } },
    ]);
  });
  it("Responses: an id that is not a string and counts that are not whole non-negative numbers are left out, not passed on", async () => {
    const events = await collect(
      streamResponses(body(data({ type: "response.completed", response: { id: 5, usage: { input_tokens: -1, output_tokens: 1.5, total_tokens: 3 } } }))),
    );
    expect(events).toEqual([
      { type: "usage", usage: { totalTokens: 3 } },
      { type: "finish", finishReason: "unknown", usage: { totalTokens: 3 } },
    ]);
  });
  it("Chat Completions: a null tool call, a tool_calls that is not a list and a call with no name do not throw a TypeError", async () => {
    const events = await collect(
      streamChat(
        body(
          data({ id: "c", choices: [{ delta: { content: 7, tool_calls: [null, { index: "x", id: 3, function: { arguments: 5 } }] } }] }),
          data({ id: "c", choices: [{ delta: { tool_calls: 1.5 } }] }),
          data({ id: "c", choices: [{ delta: "undefined", finish_reason: "stop" }] }),
          "data: [DONE]\n\n",
        ),
      ),
    );
    expect(types(events)).toEqual(["start", "error"]);
    expect((events[1] as { error: { code: string } }).error.code).toBe("invalid_upstream_event");
  });
  it("Anthropic: a text or JSON delta that is not a string is dropped and a tool_use with no id or name ends the turn with an error event", async () => {
    const events = await collect(
      streamAnthropic(
        body(
          data({ type: "message_start", message: { id: { a: 1 }, usage: { input_tokens: 2, output_tokens: -1 } } }),
          data({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ["x"] } }),
          data({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } }),
          data({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "a", input: {} } }),
        ),
      ),
    );
    expect(types(events)).toEqual(["start", "text-delta", "error"]);
    expect((events[0] as { responseId?: string }).responseId).toBeUndefined();
  });
});

describe("whole responses whose fields have the wrong type", () => {
  it("a tool call with no id or name is refused with a reason; text, counts and lists that are not text, counts and lists are ignored", async () => {
    const { partsFromAnthropic, usageFromAnthropic } = await import("./anthropic/map-out.js");
    const { partsFromChat, partsFromResponses, usageFromChat } = await import("./openai/map-out.js");
    expect(() => partsFromAnthropic({ id: "m", content: [{ type: "tool_use", name: "x", input: {} }] } as never)).toThrow(/without an id or a name/);
    expect(() => partsFromResponses({ output: [{ type: "function_call", call_id: 5, name: "x", arguments: "{}" }] } as never)).toThrow(/without an id or a name/);
    expect(() => partsFromChat({ choices: [{ message: { tool_calls: [{ id: "a", function: { arguments: "{}" } }] } }] } as never)).toThrow(/without an id or a name/);
    expect(partsFromAnthropic({ content: "oops" } as never)).toEqual([]);
    expect(partsFromAnthropic({ content: [null, { type: "text", text: 7 }, { type: "text", text: "ok" }] } as never)).toEqual([{ type: "text", text: "ok" }]);
    expect(partsFromChat({ choices: { a: 1 } } as never)).toEqual([]);
    expect(partsFromChat({ choices: [{ message: { content: ["x"], tool_calls: 3 } }] } as never)).toEqual([]);
    expect(usageFromChat({ prompt_tokens: -1, completion_tokens: 1.5, total_tokens: "7" } as never)).toEqual({});
    expect(usageFromAnthropic({ input_tokens: 3, output_tokens: -2, cache_read_input_tokens: 0.5 } as never)).toEqual({ inputTokens: 3, outputTokens: 0, totalTokens: 3 });
  });
});

describe("a reply that is not what the vendor sends (non-streaming calls)", () => {
  const reply = (v: unknown): never => ({ fetch: async () => new Response(typeof v === "string" ? v : JSON.stringify(v), { status: 200 }) }) as never;
  const req = { model: "m", messages: [{ role: "user", parts: [{ type: "text", text: "hi" }] }] } as never;

  it("generate, startJob, uploadFile and generateImage refuse a body that is not a JSON object, with a reason, not a TypeError", async () => {
    const { createOpenAIProvider } = await import("./openai/adapter.js");
    const { createAnthropicProvider } = await import("./anthropic/adapter.js");
    const { createOpenAIImageProvider } = await import("../media/openai.js");
    for (const body of ["null", "[1]", "7", "not json"]) {
      const transport = { kind: "custom", ...(reply(body) as object) } as never;
      await expect(createOpenAIProvider({ transport }).generate(req)).rejects.toMatchObject({ name: "AgentError" });
      await expect(createOpenAIProvider({ transport, dialect: "chat" }).generate(req)).rejects.toMatchObject({ name: "AgentError" });
      await expect(createAnthropicProvider({ transport }).generate(req)).rejects.toMatchObject({ name: "AgentError" });
      await expect(createOpenAIProvider({ transport }).startJob!(req)).rejects.toMatchObject({ name: "AgentError" });
      await expect(createOpenAIProvider({ transport }).uploadFile!({ filename: "a", data: new Uint8Array(1) } as never)).rejects.toMatchObject({ name: "AgentError" });
      await expect(createOpenAIImageProvider({ transport }).generateImage!({ prompt: "p" } as never)).rejects.toMatchObject({ name: "AgentError" });
    }
  });

  it("a background job or an uploaded file with no id is an error; an output that is not a list ends as a plain stop", async () => {
    const { createOpenAIProvider } = await import("./openai/adapter.js");
    const t = (v: unknown) => ({ kind: "custom", ...(reply(v) as object) }) as never;
    await expect(createOpenAIProvider({ transport: t({ status: "queued" }) }).startJob!(req)).rejects.toThrow(/without an id/);
    await expect(createOpenAIProvider({ transport: t({ bytes: 3 }) }).uploadFile!({ filename: "a", data: new Uint8Array(1) } as never)).rejects.toThrow(/no file id/);
    const out = await createOpenAIProvider({ transport: t({ id: 5, status: "completed", output: -1 }) }).generate(req);
    expect(out).toMatchObject({ parts: [], finishReason: "stop", modelId: "m" });
    expect(out.responseId).toBeUndefined();
  });

  it("generateImage skips an entry that is not an object, a model list keeps only entries with a text id, a failed response with a non-text message still fails", async () => {
    const { createOpenAIProvider } = await import("./openai/adapter.js");
    const { createOpenAIImageProvider } = await import("../media/openai.js");
    const t = (v: unknown) => ({ kind: "custom", ...(reply(v) as object) }) as never;
    await expect(createOpenAIImageProvider({ transport: t({ data: [null] }) }).generateImage!({ prompt: "p" } as never)).rejects.toThrow(/without url or b64_json/);
    const [img] = await createOpenAIImageProvider({ transport: t({ created: "x", data: [{ url: "https://x/y.png", revised_prompt: 3 }] }) }).generateImage!({ prompt: "p" } as never);
    expect(img).toMatchObject({ source: { kind: "url", url: "https://x/y.png" } });
    expect(img!.revisedPrompt).toBeUndefined();
    expect(Number.isFinite(img!.createdAt)).toBe(true);
    const models = await createOpenAIProvider({ transport: t({ data: [null, { id: 3 }, { id: "gpt-4o" }, "x"] }) }).listModels!();
    expect(models.map((m) => m.id)).toEqual(["gpt-4o"]);
    await expect(createOpenAIProvider({ transport: t({ status: "failed", error: { message: { a: 1 } } }) }).generate(req)).rejects.toMatchObject({ name: "AgentError", kind: "unknown" });
  });
});
