import { describe, expect, it } from "vitest";
import { streamChat } from "./stream.js";
import { partsFromChat } from "./map-out.js";
import type { ChatResponse } from "./wire.js";
import type { StreamEvent } from "../types.js";

/**
 * Chat Completions streaming.
 *
 * This dialect is the integration path for every OpenAI-COMPATIBLE server —
 * LM Studio, Ollama, vLLM, Together, Groq — because they implement
 * /chat/completions and nothing else. Real OpenAI runs the Responses dialect,
 * so nothing here is exercised by pointing the kit at openai.com: this is the
 * least-covered and most-used path in the adapter, which is exactly how a
 * doubled tool name shipped.
 */

const sse = (chunks: object[]): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
};

const chunk = (delta: unknown, finish: string | null = null) => ({
  id: "chatcmpl-1",
  object: "chat.completion.chunk",
  created: 1,
  model: "test-model",
  choices: [{ index: 0, delta, finish_reason: finish }],
});

async function collect(body: ReadableStream<Uint8Array>): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of streamChat(body)) out.push(e);
  return out;
}

const calls = (events: StreamEvent[]) =>
  events.filter((e): e is Extract<StreamEvent, { type: "tool-call-end" }> => e.type === "tool-call-end");

describe("streamChat tool calls", () => {
  // The regression. Every OpenAI-compatible server observed sends the function
  // name complete on the first fragment; the accumulator both seeded and
  // appended it, so `visualize` arrived as `visualizevisualize` and the
  // registry answered "not-found" for a tool that was plainly registered.
  it("does not double a name that arrives whole on the first fragment", async () => {
    const events = await collect(
      sse([
        chunk({ role: "assistant" }),
        chunk({ tool_calls: [{ index: 0, id: "call_1", function: { name: "visualize", arguments: "" } }] }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: '{"kind":"table"}' } }] }),
        chunk({}, "tool_calls"),
      ]),
    );

    const ended = calls(events);
    expect(ended).toHaveLength(1);
    expect(ended[0]!.name).toBe("visualize");
    expect(ended[0]!.callId).toBe("call_1");
    expect(ended[0]!.input).toEqual({ kind: "table" });

    // The announcement carries the same name — a UI that renders the start
    // event must not show a different tool than the one that ran.
    const started = events.find((e) => e.type === "tool-call-start");
    expect(started).toMatchObject({ name: "visualize" });
  });

  // The protocol permits splitting the name, which is why it accumulates at
  // all. Fixing the double must not break the case the += was there for.
  it("still concatenates a name split across fragments", async () => {
    const events = await collect(
      sse([
        chunk({ tool_calls: [{ index: 0, id: "call_2", function: { name: "visu" } }] }),
        chunk({ tool_calls: [{ index: 0, function: { name: "alize" } }] }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: "{}" } }] }),
        chunk({}, "tool_calls"),
      ]),
    );
    expect(calls(events)[0]!.name).toBe("visualize");
  });

  // Correlation is by `index`, so two calls interleaved across fragments must
  // not bleed into each other.
  it("keeps parallel calls separate", async () => {
    const events = await collect(
      sse([
        chunk({
          tool_calls: [
            { index: 0, id: "a", function: { name: "alpha", arguments: "" } },
            { index: 1, id: "b", function: { name: "beta", arguments: "" } },
          ],
        }),
        chunk({ tool_calls: [{ index: 1, function: { arguments: '{"n":2}' } }] }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: '{"n":1}' } }] }),
        chunk({}, "tool_calls"),
      ]),
    );
    const ended = calls(events);
    expect(ended.map((c) => c.name).sort()).toEqual(["alpha", "beta"]);
    expect(ended.find((c) => c.name === "alpha")!.input).toEqual({ n: 1 });
    expect(ended.find((c) => c.name === "beta")!.input).toEqual({ n: 2 });
  });

  // An id that only shows up on a later fragment must still reach the call.
  it("adopts an id that arrives after the name", async () => {
    const events = await collect(
      sse([
        chunk({ tool_calls: [{ index: 0, function: { name: "late" } }] }),
        chunk({ tool_calls: [{ index: 0, id: "call_late", function: { arguments: "{}" } }] }),
        chunk({}, "tool_calls"),
      ]),
    );
    expect(calls(events)[0]!.callId).toBe("call_late");
  });
});

describe("streamChat reasoning", () => {
  // `reasoning_content` is non-standard but is what the compatible servers
  // emit for a thinking model. The pair with partsFromChat below is the point:
  // both modes must surface it, or the same model says different things
  // depending on a config flag.
  it("surfaces reasoning_content as reasoning deltas", async () => {
    const events = await collect(
      sse([
        chunk({ role: "assistant" }),
        chunk({ reasoning_content: "weighing " }),
        chunk({ reasoning_content: "the options" }),
        chunk({ content: "Use HS256." }),
        chunk({}, "stop"),
      ]),
    );
    const reasoning = events
      .filter((e): e is Extract<StreamEvent, { type: "reasoning-delta" }> => e.type === "reasoning-delta")
      .map((e) => e.delta)
      .join("");
    expect(reasoning).toBe("weighing the options");
  });
});

describe("Chat dialect: sync and stream agree", () => {
  // The asymmetry this closes: reasoning_content was declared on the stream
  // chunk and handled, but absent from the non-streamed response type and
  // never read — so `mode: "sync"` dropped a thinking model's reasoning on the
  // floor while `mode: "stream"` kept it.
  it("keeps reasoning_content in the non-streamed response too", () => {
    const res = {
      id: "chatcmpl-1",
      object: "chat.completion",
      model: "test-model",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant" as const,
            reasoning_content: "weighing the options",
            content: "Use HS256.",
          },
          finish_reason: "stop",
        },
      ],
    } satisfies ChatResponse;

    const parts = partsFromChat(res);
    expect(parts).toEqual([
      { type: "reasoning", text: "weighing the options" },
      { type: "text", text: "Use HS256." },
    ]);
  });

  it("emits nothing extra when the server sends no reasoning", () => {
    const res = {
      id: "chatcmpl-2",
      object: "chat.completion",
      model: "test-model",
      choices: [
        { index: 0, message: { role: "assistant" as const, content: "Plain answer." }, finish_reason: "stop" },
      ],
    } satisfies ChatResponse;

    expect(partsFromChat(res)).toEqual([{ type: "text", text: "Plain answer." }]);
  });
});

/**
 * A server that fails in the middle of a reply sends one `data: {"error": ...}` frame and stops: no finish reason,
 * no [DONE]. Super Router does exactly this when its own stream to the model breaks. Read as nothing, the frame left
 * a stream "ended before it finished" whatever the cause.
 */
describe("streamChat error frames", () => {
  const raw = (lines: string[]): ReadableStream<Uint8Array> => {
    const encoder = new TextEncoder();
    return new ReadableStream({
      start(controller) {
        for (const l of lines) controller.enqueue(encoder.encode(l));
        controller.close();
      },
    });
  };
  const frame = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

  it("ends the stream with the server's own code and message", async () => {
    const events = await collect(
      raw([frame(chunk({ content: "partial " })), frame({ error: { code: "stream_interrupted", message: "upstream closed" } })]),
    );
    expect(events.filter((e) => e.type === "text-delta")).toHaveLength(1);
    const error = events.at(-1) as Extract<StreamEvent, { type: "error" }>;
    expect(error.type).toBe("error");
    const failure = error.error as { kind: string; message: string; retryable: boolean };
    expect(failure.message).toContain("stream_interrupted");
    expect(failure.message).toContain("upstream closed");
    // A code the kit does not know is a stream that broke: asked again, like a stream cut short.
    expect(failure.kind).toBe("network");
    expect(failure.retryable).toBe(true);
    expect(events.some((e) => e.type === "finish")).toBe(false);
  });

  it("keeps the kind of a code the kit knows", async () => {
    const events = await collect(raw([frame({ error: { type: "rate_limit_exceeded", message: "slow down" } })]));
    expect((events.at(-1) as Extract<StreamEvent, { type: "error" }>).error).toMatchObject({ kind: "rate-limit" });
    const context = await collect(raw([frame({ error: { code: "context_length_exceeded", message: "too long" } })]));
    expect((context.at(-1) as Extract<StreamEvent, { type: "error" }>).error).toMatchObject({ kind: "context-length" });
  });

  it("reads an error that is a bare string, or empty", async () => {
    const text = await collect(raw([frame({ error: "model overloaded" })]));
    expect((text.at(-1) as Extract<StreamEvent, { type: "error" }>).error).toMatchObject({ message: expect.stringContaining("model overloaded") });
    const empty = await collect(raw([frame({ error: {} })]));
    expect((empty.at(-1) as Extract<StreamEvent, { type: "error" }>).type).toBe("error");
  });

  it("ignores an error frame that arrives after the reply finished", async () => {
    const events = await collect(raw([frame(chunk({ content: "done" }, "stop")), frame({ error: { message: "late" } }), "data: [DONE]\n\n"]));
    expect(events.at(-1)).toMatchObject({ type: "finish", finishReason: "stop" });
    expect(events.some((e) => e.type === "error")).toBe(false);
  });

  it("does not take a normal chunk for an error", async () => {
    const events = await collect(sse([{ ...chunk({ content: "hi" }), error: null }, chunk({}, "stop")]));
    expect(events.at(-1)).toMatchObject({ type: "finish", finishReason: "stop" });
  });

  it("still says the stream ended early when it simply ends", async () => {
    await expect(collect(raw([frame(chunk({ content: "half" }))]))).rejects.toThrow(/ended before it finished/);
  });
});
