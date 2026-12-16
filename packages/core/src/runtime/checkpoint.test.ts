// The repeat guard and checkpoint/resume beyond what the shared conformance cases pin: Super Chat's own options
// (`maxIdentical`), events (`repeat-blocked`, `run-resumed`), the messages a checkpoint carries, and refusals.

import { describe, expect, it } from "vitest";
import { ContextBuilder } from "../context/builder.js";
import type { Message } from "../content/types.js";
import { withCard } from "../cards/types.js";
import type { NormalizedRequest, Provider, StreamEvent } from "../providers/types.js";
import { ToolRegistry } from "../tools/registry.js";
import type { ToolDefinition } from "../tools/types.js";
import { canonicalJson, type RunCheckpoint } from "./checkpoint.js";
import { initialRunState, reduceRunEvent, type RunEvent } from "./events.js";
import { runAgent, type RunConfig } from "./run.js";
import { consecutiveFailures } from "./stop.js";

type Part = { type: "text"; text: string } | { type: "tool-call"; callId: string; name: string; input: unknown };

/** A provider that answers each model call with the next scripted parts, recording each request. */
function scripted(turns: Part[][]) {
  const requests: NormalizedRequest[] = [];
  let i = 0;
  const provider: Provider = {
    id: "script",
    label: "script",
    capabilities: { streaming: true, backgroundJobs: false, resumableStreams: false, tools: true, parallelToolCalls: true, images: false, files: false, audio: false, reasoning: false, strictJsonSchema: false, serverSideHistory: false, fileUpload: false },
    transport: { kind: "custom", credentialSafe: true, fetch: async () => { throw new Error("no network"); } } as never,
    generate: async () => { throw new Error("sync not used"); },
    async *stream(req): AsyncGenerator<StreamEvent> {
      requests.push(JSON.parse(JSON.stringify(req)));
      const parts = turns[i++];
      if (!parts) throw new Error("script ran out of model turns");
      yield { type: "start", modelId: "script-1" };
      for (const p of parts) {
        if (p.type === "text") yield { type: "text-delta", delta: p.text };
        else {
          yield { type: "tool-call-start", callId: p.callId, name: p.name };
          yield { type: "tool-call-end", callId: p.callId, name: p.name, input: p.input };
        }
      }
      const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
      yield { type: "finish", finishReason: parts.some((p) => p.type === "tool-call") ? "tool-calls" : "stop", usage };
    },
  };
  return { provider, requests };
}

const call = (callId: string, input: unknown, name = "lookup"): Part => ({ type: "tool-call", callId, name, input });

function config(provider: Provider, tools: ToolDefinition[], extra: Partial<RunConfig> = {}): RunConfig {
  return {
    provider,
    model: "script-1",
    contextBuilder: new ContextBuilder({ identity: "test", contextWindow: 32_000 }),
    tools: new ToolRegistry().registerAll(tools, ["observer"]),
    toolResolution: { presets: ["observer"] },
    ...extra,
  };
}

async function collect(gen: AsyncGenerator<RunEvent>): Promise<RunEvent[]> {
  const out: RunEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

const lookup = (ran: unknown[] = []): ToolDefinition => ({
  name: "lookup",
  description: "Look something up.",
  inputSchema: { type: "object", properties: {} },
  execute: (input) => {
    ran.push(input);
    return { output: { hit: true } };
  },
});

describe("repeat guard", () => {
  it("compares inputs as JSON values: key order does not matter, nesting does", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: 0 } })).toBe(canonicalJson({ a: { c: 0, d: [1, { x: 1, y: 2 }] }, b: 1 }));
    expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
    expect(canonicalJson(undefined)).toBe("null");
  });

  it("maxIdentical lets that many identical calls run, then blocks, announcing each block", async () => {
    const ran: unknown[] = [];
    const { provider, requests } = scripted([[call("c1", { q: 1 })], [call("c2", { q: 1 })], [call("c3", { q: 1 })], [{ type: "text", text: "ok" }]]);
    const events = await collect(runAgent([], config(provider, [lookup(ran)], { repeatGuard: { maxIdentical: 2 } })));
    expect(ran).toHaveLength(2);
    const blocked = events.filter((e) => e.type === "repeat-blocked");
    expect(blocked).toEqual([{ type: "repeat-blocked", callId: "c3", name: "lookup", input: { q: 1 }, count: 2 }]);
    const result = events.find((e) => e.type === "tool-result" && e.callId === "c3");
    expect(result).toMatchObject({ failure: "denied", output: { error: expect.stringContaining("Repeated call") } });
    // The model is told, in the next request.
    expect(JSON.stringify(requests.at(-1)!.messages)).toContain("Repeated call");
    // And the reducer keeps the trace.
    const state = events.reduce(reduceRunEvent, initialRunState("", "stream"));
    expect(state.repeats).toEqual([{ callId: "c3", name: "lookup", count: 2 }]);
  });

  it("with consecutiveFailures, ends a run that keeps repeating itself", async () => {
    const { provider } = scripted([[call("c1", { q: 1 })], [call("c2", { q: 1 })], [call("c3", { q: 1 })], [{ type: "text", text: "never" }]]);
    const events = await collect(runAgent([], config(provider, [lookup()], { repeatGuard: true, stopWhen: [consecutiveFailures(2)] })));
    expect(events.filter((e) => e.type === "repeat-blocked").map((e) => (e as { callId: string }).callId)).toEqual(["c2", "c3"]);
    expect(events.at(-1)).toMatchObject({ type: "run-finish", finishReason: "stop", steps: 3 });
  });

  it("refuses a maxIdentical below one as a failed run, before any model call", async () => {
    const { provider, requests } = scripted([]);
    const events = await collect(runAgent([], config(provider, [lookup()], { repeatGuard: { maxIdentical: 0 } })));
    expect(requests).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ type: "run-finish", finishReason: "error" });
  });
});

describe("checkpoint and resume", () => {
  const user: Message = { id: "u1", role: "user", parts: [{ type: "text", text: "Chart it" }], createdAt: 0 };
  const chart: ToolDefinition = {
    name: "chart",
    description: "Draw a chart.",
    inputSchema: { type: "object", properties: {} },
    execute: () => ({ output: withCard({ points: 3 }, { kind: "callout", tone: "info", body: "a chart" } as never) }),
  };

  it("carries the messages written so far; a resumed run sends them, card payloads stripped, and never repeats a step", async () => {
    const first = scripted([[call("c1", {}, "chart")]]);
    const checkpoints: RunCheckpoint[] = [];
    // Process one dies when the second model call starts: the provider has nothing more to say.
    const crashed = await collect(runAgent([user], config(first.provider, [chart], { onCheckpoint: (cp) => checkpoints.push(cp) })));
    expect(crashed.at(-1)).toMatchObject({ type: "run-finish", finishReason: "error" });

    // The last checkpoint taken while the run was healthy: about to ask the model for step 1.
    const saved = [...checkpoints].reverse().find((c) => c.state.phase === "model" && c.state.step === 1)!;
    expect(saved.state).toMatchObject({ v: 0, step: 1, attempted: 2, phase: "model" });
    expect(saved.messages.map((m) => m.role)).toEqual(["assistant", "tool"]);
    // Persisted form: the card payload is kept for the host...
    expect(JSON.stringify(saved.messages[1])).toContain("$card");

    const second = scripted([[{ type: "text", text: "Here it is." }]]);
    const events = await collect(runAgent([user], config(second.provider, [chart], { resume: JSON.parse(JSON.stringify(saved)) })));
    expect(events[0]).toMatchObject({ type: "run-resumed", step: 1, phase: "model" });
    expect(events.some((e) => e.type === "run-start" || e.type === "step-start" || e.type === "tool-call")).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: "run-finish", finishReason: "stop", steps: 2 });
    // ...and stripped for the model, exactly as a live run sends it.
    const sent = JSON.stringify(second.requests[0]!.messages);
    expect(sent).toContain("Chart it");
    expect(sent).toContain("[callout card shown to the user]");
    expect(sent).not.toContain("$card");
  });

  it("refuses a checkpoint it cannot continue before emitting anything", async () => {
    const { provider } = scripted([]);
    const bad = { state: { v: 1, runId: "r", mode: "stream", step: 0, attempted: 1, usage: {}, streaks: [], seen: [], phase: "model" }, messages: [] };
    const events: RunEvent[] = [];
    await expect(async () => {
      for await (const e of runAgent([], config(provider, [lookup()], { resume: bad as never }))) events.push(e);
    }).rejects.toThrow(/resume/);
    expect(events).toEqual([]);
    const unknownPhase = { ...bad, state: { ...bad.state, v: 0, phase: "dreaming" } };
    await expect(collect(runAgent([], config(provider, [lookup()], { resume: unknownPhase as never })))).rejects.toThrow(/resume/);
  });

  it("a host whose checkpoint store throws does not lose the person's turn", async () => {
    const { provider } = scripted([[{ type: "text", text: "fine" }]]);
    const events = await collect(runAgent([], config(provider, [lookup()], { onCheckpoint: () => { throw new Error("disk full"); } })));
    expect(events.at(-1)).toMatchObject({ type: "run-finish", finishReason: "stop" });
  });
});
