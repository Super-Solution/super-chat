// Replay signatures through the whole persistence path, the way an app runs:
// provider stream → runAgent's collector → RunEvent → reduceRunEvent → the
// client's commit → a ThreadStore that serializes to JSON → a fresh client
// opening the thread → the next request on the wire.
//
// Gemini is the strictest case: it signs function calls (required back),
// thoughts and text (recommended back), sometimes on an empty-text part.

import { describe, expect, it } from "vitest";
import {
  ContextBuilder,
  ToolRegistry,
  createGeminiProvider,
  createMemoryThreadStore,
  type ThreadStore,
  type Transport,
  type TransportRequest,
} from "@supersolutions/super-harness-core";
import { AgentClient } from "./client.js";

const sse = (...chunks: unknown[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      for (const c of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(c)}\n\n`));
      controller.close();
    },
  });

/** Answers each call with the next stream, recording what was sent. */
function scripted(replies: (() => ReadableStream<Uint8Array>)[]): Transport & { sent: TransportRequest[] } {
  const sent: TransportRequest[] = [];
  return {
    kind: "custom",
    credentialSafe: true,
    sent,
    async fetch(req: TransportRequest): Promise<Response> {
      sent.push(req);
      const next = replies[sent.length - 1];
      if (!next) throw new Error(`unexpected call ${sent.length}`);
      return new Response(next(), { status: 200, headers: { "content-type": "text/event-stream" } });
    },
  };
}

/** A store that keeps only JSON, as localStorage or a database would. */
function jsonStore(): ThreadStore {
  const inner = createMemoryThreadStore();
  const roundTrip = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
  return {
    ...inner,
    save: (t) => inner.save(roundTrip(t)),
    load: async (id) => roundTrip(await inner.load(id)),
  };
}

const registry = () =>
  new ToolRegistry().register(
    {
      name: "echo",
      description: "Echo.",
      inputSchema: { type: "object" },
      execute: (input) => ({ output: { echoed: (input as { value: string }).value } }),
    },
    ["observer"],
  );

const clientFor = (transport: Transport, threadStore: ThreadStore) =>
  new AgentClient({
    provider: createGeminiProvider({ transport }),
    model: "gemini-4-hydrogen",
    contextBuilder: new ContextBuilder({ identity: "Test.", contextWindow: 32_000 }),
    tools: registry(),
    toolResolution: { presets: ["observer"] },
    mode: "stream",
    threadStore,
  });

const flush = () => new Promise((r) => setTimeout(r, 0));

type WireBody = { contents: { role: string; parts: Record<string, unknown>[] }[] };

describe("replay signatures survive save, reload and resend", () => {
  it("sends every signature back from a thread opened in a fresh client", async () => {
    const transport = scripted([
      // Step 1: a signed thought, text, then parallel calls — Gemini signs only the first.
      () =>
        sse(
          { candidates: [{ content: { parts: [{ text: "Need both.", thought: true, thoughtSignature: "think-sig" }] } }] },
          { candidates: [{ content: { parts: [{ text: "Checking both." }] } }] },
          {
            candidates: [
              {
                content: {
                  parts: [
                    { functionCall: { name: "echo", args: { value: "a" }, id: "fc-1" }, thoughtSignature: "call-sig" },
                    { functionCall: { name: "echo", args: { value: "b" }, id: "fc-2" } },
                  ],
                },
                finishReason: "STOP",
              },
            ],
          },
        ),
      // Step 2: the answer, its signature on a trailing empty-text part.
      () =>
        sse(
          { candidates: [{ content: { parts: [{ text: "Both echoed." }] } }] },
          { candidates: [{ content: { parts: [{ text: "", thoughtSignature: "tail-sig" }] }, finishReason: "STOP" }] },
        ),
      // Turn 2, from the reloaded thread.
      () => sse({ candidates: [{ content: { parts: [{ text: "You're welcome." }] }, finishReason: "STOP" }] }),
    ]);
    const store = jsonStore();

    const first = clientFor(transport, store);
    await first.send("echo a and b");
    await flush();
    const threadId = first.store.get().id;

    // What was saved is what the client committed.
    const saved = await store.load(threadId);
    const savedParts = saved!.messages.find((m) => m.role === "assistant")!.parts;
    expect(savedParts).toContainEqual({ type: "reasoning", text: "Need both.", signature: "think-sig" });
    expect(savedParts).toContainEqual(expect.objectContaining({ type: "tool-call", callId: "fc-1", signature: "call-sig" }));
    expect(savedParts).toContainEqual({ type: "text", text: "", signature: "tail-sig" });
    const fc2 = savedParts.find((p) => p.type === "tool-call" && p.callId === "fc-2");
    expect(fc2).not.toHaveProperty("signature");

    // A fresh client (a reloaded page) opens the thread and sends the next turn.
    const second = clientFor(transport, store);
    expect(await second.openThread(threadId)).toBe(true);
    await second.send("thanks");

    const body = transport.sent[2]!.body as WireBody;
    const parts = body.contents.flatMap((c) => c.parts);
    expect(parts).toContainEqual({ text: "Need both.", thought: true, thoughtSignature: "think-sig" });
    expect(parts).toContainEqual({ functionCall: { name: "echo", args: { value: "a" }, id: "fc-1" }, thoughtSignature: "call-sig" });
    expect(parts).toContainEqual({ functionCall: { name: "echo", args: { value: "b" }, id: "fc-2" } });
    expect(parts).toContainEqual({ text: "", thoughtSignature: "tail-sig" });

    // Calls, then all results in a user turn, then the answer: "FC1, FC2, FR1, FR2".
    const roles = body.contents.map((c) => [c.role, c.parts.map((p) => Object.keys(p).find((k) => k !== "thoughtSignature"))]);
    expect(roles).toEqual([
      ["user", ["text"]],
      ["model", ["text", "text", "functionCall", "functionCall"]],
      ["user", ["functionResponse", "functionResponse"]],
      ["model", ["text", "text"]],
      ["user", ["text"]],
    ]);
  });
});
