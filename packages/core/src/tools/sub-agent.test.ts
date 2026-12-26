// A sub-agent as a tool: a clean context in, one answer out, the caller's person and stop button all the way down.

import { describe, expect, it } from "vitest";
import { ContextBuilder } from "../context/builder.js";
import type { Message } from "../content/types.js";
import type { NormalizedRequest, Provider, StreamEvent } from "../providers/types.js";
import type { RunEvent } from "../runtime/events.js";
import { runAgent, type RunConfig } from "../runtime/run.js";
import { ToolRegistry } from "./registry.js";
import { createSubAgentTool, type SubAgentConfig } from "./sub-agent.js";
import type { ToolDefinition } from "./types.js";

type Turn = { text?: string; call?: { callId: string; name: string; input: unknown } };

function script(turns: Turn[]) {
  const requests: NormalizedRequest[] = [];
  let asked = 0;
  const provider: Provider = {
    id: "script",
    label: "script",
    capabilities: { streaming: true, backgroundJobs: false, resumableStreams: false, tools: true, parallelToolCalls: true, images: false, files: false, audio: false, reasoning: false, strictJsonSchema: false, serverSideHistory: false, fileUpload: false },
    transport: { kind: "custom", credentialSafe: true, fetch: async () => { throw new Error("no network"); } } as never,
    generate: async () => { throw new Error("sync not used"); },
    async *stream(request): AsyncGenerator<StreamEvent> {
      requests.push(JSON.parse(JSON.stringify(request)));
      const turn = turns[asked++];
      if (!turn) throw new Error("the script has no more turns");
      yield { type: "start", modelId: "script-1" };
      if (turn.text) yield { type: "text-delta", delta: turn.text };
      if (turn.call) {
        yield { type: "tool-call-start", callId: turn.call.callId, name: turn.call.name };
        yield { type: "tool-call-end", ...turn.call };
      }
      yield { type: "finish", finishReason: turn.call ? "tool-calls" : "stop", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } };
    },
  };
  return { provider, requests };
}

const config = (provider: Provider, tools: ToolDefinition[], extra: Partial<RunConfig> = {}) => ({
  provider,
  model: "script-1",
  contextBuilder: new ContextBuilder({ identity: "test", contextWindow: 32_000 }),
  tools: new ToolRegistry().registerAll(tools, ["all"]),
  toolResolution: { presets: ["all"] },
  ...extra,
});

const question: Message = { id: "u1", role: "user", parts: [{ type: "text", text: "Secret context. Find out X." }], createdAt: 0 };
const call = (name: string, input: unknown, callId = "c1"): Turn => ({ call: { callId, name, input } });

async function collect(gen: AsyncGenerator<RunEvent>) {
  const out: RunEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
}
const result = (events: RunEvent[]) => events.find((e) => e.type === "tool-result") as Extract<RunEvent, { type: "tool-result" }>;

describe("a sub-agent tool", () => {
  it("sees only its task, runs as the same person, and hands back what it said after its last tool call", async () => {
    const seen: unknown[] = [];
    const look: ToolDefinition = {
      name: "look",
      description: "look",
      inputSchema: { type: "object", properties: {} },
      execute: (_input, ctx) => {
        seen.push([ctx.vars.userId, ctx.vars.corpus]);
        return { output: { found: "y" } };
      },
    };
    const child = script([{ text: "Let me look. ", call: { callId: "k1", name: "look", input: {} } }, { text: "X is y." }]);
    const parent = script([call("research", { task: "What is X?" }), { text: "It is y." }]);
    const events: RunEvent[] = [];
    const research = createSubAgentTool({
      name: "research",
      description: "research",
      config: () => config(child.provider, [look], { vars: { corpus: "law" } }) as SubAgentConfig,
      onEvent: (event) => events.push(event),
    });

    const out = await collect(runAgent([question], config(parent.provider, [research], { vars: { userId: "ann" } })));

    expect(result(out).output).toEqual({ answer: "X is y.", steps: 2 });
    expect(seen).toEqual([["ann", "law"]]);
    expect(JSON.stringify(child.requests[0]!.messages)).not.toContain("Secret context");
    expect(events.at(-1)).toMatchObject({ type: "run-finish" });
    // The sub-agent's working stays out of the caller's history.
    expect(JSON.stringify(parent.requests[1]!.messages)).not.toContain("Let me look");
  });

  it("refuses to start another sub-agent from inside one", async () => {
    const inner = script([]);
    const nested = createSubAgentTool({ name: "nested", description: "n", config: () => config(inner.provider, []) as SubAgentConfig });
    const child = script([call("nested", { task: "again" }, "k1"), { text: "I could not." }]);
    const events: RunEvent[] = [];
    const outer = createSubAgentTool({
      name: "outer",
      description: "o",
      config: () => config(child.provider, [nested]) as SubAgentConfig,
      onEvent: (event) => events.push(event),
    });
    await collect(runAgent([question], config(script([call("outer", { task: "go" }), { text: "ok" }]).provider, [outer])));

    expect(result(events)).toMatchObject({ failure: "denied", output: { error: expect.stringContaining("cannot start another") } });
    expect(inner.requests).toHaveLength(0);
  });

  it("asks for approval through the caller, and cannot act where the caller cannot ask", async () => {
    const ran: unknown[] = [];
    const send: ToolDefinition = {
      name: "send",
      description: "send",
      side: "confirm",
      inputSchema: { type: "object", properties: {} },
      execute: () => {
        ran.push(1);
        return { output: { sent: true } };
      },
    };
    const attempt = async (onUserDecision?: RunConfig["onUserDecision"]) => {
      const child = script([call("send", {}, "k1"), { text: "Finished." }]);
      const helper = createSubAgentTool({ name: "helper", description: "h", config: () => config(child.provider, [send]) as SubAgentConfig });
      return collect(runAgent([question], config(script([call("helper", { task: "send it" }), { text: "ok" }]).provider, [helper], { ...(onUserDecision ? { onUserDecision } : {}) })));
    };

    await attempt();
    expect(ran).toHaveLength(0);

    const asked = await attempt(async (callId, card) => ({ cardId: card.id, callId, kind: "confirm", type: "confirm", at: 0 }));
    expect(asked.some((e) => e.type === "awaiting-user" && e.callId === "c1")).toBe(true);
    expect(ran).toHaveLength(1);

    await attempt(async (callId, card) => ({ cardId: card.id, callId, kind: "confirm", type: "cancel", at: 0 }));
    expect(ran).toHaveLength(1);
  });

  it("reports a task that failed as a failed call, so the caller knows there is no answer", async () => {
    const helper = createSubAgentTool({ name: "helper", description: "h", config: () => config(script([]).provider, []) as SubAgentConfig });
    const out = await collect(runAgent([question], config(script([call("helper", { task: "go" }), { text: "ok" }]).provider, [helper])));
    expect(result(out)).toMatchObject({ failure: "execution-error", output: { error: expect.stringContaining("did not finish") } });
    expect(out.at(-1)).toMatchObject({ type: "run-finish", finishReason: "stop" });
  });
});
