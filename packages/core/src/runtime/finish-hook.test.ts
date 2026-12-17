import { describe, expect, it } from "vitest";
import { ContextBuilder } from "../context/builder.js";
import { createOpenAIProvider } from "../providers/openai/adapter.js";
import { ToolRegistry } from "../tools/registry.js";
import { userMessage } from "../content/parts.js";
import { runAgent, type RunConfig } from "./run.js";
import { initialRunState, reduceRunEvent, type RunEvent } from "./events.js";
import { isFinishNudge, type BeforeFinish } from "./finish-hook.js";
import type { Transport, TransportRequest } from "../transport/types.js";
import type { ToolDefinition } from "../tools/types.js";

function mockTransport(responses: unknown[]): Transport & { sent: TransportRequest[] } {
  const sent: TransportRequest[] = [];
  let i = 0;
  return {
    kind: "custom",
    credentialSafe: true,
    sent,
    async fetch(req: TransportRequest): Promise<Response> {
      sent.push(req);
      const body = responses[Math.min(i, responses.length - 1)];
      i += 1;
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    },
  };
}
const text = (t: string) => ({
  id: "r",
  object: "response",
  created_at: 0,
  model: "m",
  status: "completed",
  output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: t }] }],
  usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
});
const call = (name: string, callId: string) => ({
  id: "r",
  object: "response",
  created_at: 0,
  model: "m",
  status: "completed",
  output: [{ type: "function_call", call_id: callId, name, arguments: "{}" }],
  usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
});
const lookup: ToolDefinition = { name: "lookup", description: "Look something up.", inputSchema: { type: "object", properties: {} }, execute: () => ({ output: { found: true } }) };

async function drive(responses: unknown[], extra: Partial<RunConfig>) {
  const transport = mockTransport(responses);
  const events: RunEvent[] = [];
  const config: RunConfig = {
    provider: createOpenAIProvider({ transport, dialect: "responses" }),
    model: "m",
    contextBuilder: new ContextBuilder({ contextWindow: 32_000 }),
    tools: new ToolRegistry().registerAll([lookup], ["observer"]),
    toolResolution: { presets: ["observer"] },
    mode: "sync",
    ...extra,
  };
  for await (const e of runAgent([userMessage("Read all the files.")], config)) events.push(e);
  return { events, transport };
}
const bodies = (t: { sent: TransportRequest[] }) => t.sent.map((r) => JSON.stringify(r.body));

describe("RunConfig.beforeFinish", () => {
  it("is not called, and nothing changes, when it is not set", async () => {
    const { events, transport } = await drive([text("Which file first?")], {});
    expect(transport.sent).toHaveLength(1);
    expect(events.some((e) => e.type === "finish-nudge")).toBe(false);
  });

  it("sends the model back with the host's reminder, then accepts the finished answer", async () => {
    const seen: { step: number; text: string; nudges: number; finishReason: string }[] = [];
    const beforeFinish: BeforeFinish = (c) => {
      seen.push({ step: c.step, text: c.text, nudges: c.nudges, finishReason: c.finishReason });
      return c.text.includes("Which") ? { action: "nudge", message: "Do not ask. Read them.", reason: "asked instead of doing" } : undefined;
    };
    const { events, transport } = await drive([text("Which file first?"), call("lookup", "c1"), text("Read them all: done.")], { beforeFinish });

    expect(seen).toEqual([
      { step: 0, text: "Which file first?", nudges: 0, finishReason: "stop" },
      { step: 2, text: "Read them all: done.", nudges: 1, finishReason: "stop" },
    ]);
    const nudge = events.find((e) => e.type === "finish-nudge");
    expect(nudge).toEqual({ type: "finish-nudge", step: 0, nudge: 1, message: "Do not ask. Read them.", reason: "asked instead of doing" });
    expect(transport.sent).toHaveLength(3);
    // The reminder reaches the model as a user message, after the answer it answers.
    expect(bodies(transport)[0]).not.toContain("Do not ask");
    expect(bodies(transport)[1]).toContain("Do not ask. Read them.");
    const finish = events.at(-1) as Extract<RunEvent, { type: "run-finish" }>;
    expect(finish).toMatchObject({ type: "run-finish", finishReason: "stop", steps: 3 });
    // A reducer keeps the trace.
    expect(events.reduce(reduceRunEvent, initialRunState("run", "sync")).nudges).toEqual([{ step: 0, nudge: 1, reason: "asked instead of doing" }]);
  });

  it("accepts on an explicit accept, a hook that throws, and an empty message", async () => {
    for (const beforeFinish of [
      (() => ({ action: "accept" })) as BeforeFinish,
      (() => {
        throw new Error("check failed");
      }) as BeforeFinish,
      (async () => ({ action: "nudge", message: "  " })) as BeforeFinish,
    ]) {
      const { events, transport } = await drive([text("Done.")], { beforeFinish });
      expect(transport.sent).toHaveLength(1);
      expect(events.at(-1)).toMatchObject({ type: "run-finish", finishReason: "stop" });
      expect(events.some((e) => e.type === "error" || e.type === "finish-nudge")).toBe(false);
    }
  });

  it("stops sending reminders at maxFinishNudges (3 unless set), whatever the hook says", async () => {
    let calls = 0;
    const beforeFinish: BeforeFinish = () => {
      calls += 1;
      return { action: "nudge", message: "Again." };
    };
    const { events, transport } = await drive([text("no")], { beforeFinish, maxSteps: 20 });
    expect(events.filter((e) => e.type === "finish-nudge")).toHaveLength(3);
    expect(transport.sent).toHaveLength(4);
    expect(calls).toBe(3);

    const one = await drive([text("no")], { beforeFinish, maxSteps: 20, maxFinishNudges: 1 });
    expect(one.events.filter((e) => e.type === "finish-nudge")).toHaveLength(1);
  });

  it("does not send a reminder when no step is left to use it", async () => {
    const beforeFinish: BeforeFinish = () => ({ action: "nudge", message: "Again." });
    const { events, transport } = await drive([text("no")], { beforeFinish, maxSteps: 2 });
    // Step 0 is nudged; step 1 is the last, so its answer stands.
    expect(events.filter((e) => e.type === "finish-nudge")).toHaveLength(1);
    expect(transport.sent).toHaveLength(2);
    expect(events.at(-1)).toMatchObject({ type: "run-finish", finishReason: "stop" });
  });

  it("marks the reminder and records it in a checkpoint, so a resumed run counts it", async () => {
    const checkpoints: { messages: { metadata?: { superchat?: string } }[] }[] = [];
    const beforeFinish: BeforeFinish = (c) => (c.nudges === 0 ? { action: "nudge", message: "Again." } : undefined);
    await drive([text("a"), text("b")], { beforeFinish, onCheckpoint: (c) => checkpoints.push(c as never) });
    const last = checkpoints.at(-1)!;
    expect(last.messages.filter((m) => isFinishNudge(m as never))).toHaveLength(1);
    expect(last.messages.find((m) => m.metadata?.superchat === "finish-nudge")).toBeDefined();
  });
});
