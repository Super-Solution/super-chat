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
