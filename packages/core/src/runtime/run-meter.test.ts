import { describe, expect, it } from "vitest";
import { ContextBuilder } from "../context/builder.js";
import { createOpenAIProvider } from "../providers/openai/adapter.js";
import { withAnonymousCallIds } from "../providers/call-id.js";
import { ToolRegistry } from "../tools/registry.js";
import { userMessage } from "../content/parts.js";
import { runAgent } from "./run.js";
import type { RunEvent } from "./events.js";
import { createRunMeter, usageTokens, withUsageMeter, wrapUpTools, DEFAULT_WRAP_UP_NOTE, DEFAULT_FINISHING_NOTE } from "./run-meter.js";
import type { Provider, StreamEvent } from "../providers/types.js";
import type { ToolDefinition, ToolExecutionContext } from "../tools/types.js";
import type { Transport, TransportRequest } from "../transport/types.js";

const clock = () => {
  let t = 1_000;
  return { now: () => t, tick: (ms: number) => void (t += ms) };
};
const tool = (name: string, execute: (input: unknown) => unknown = () => ({ ok: true })): ToolDefinition =>
  ({ name, description: name, side: "read", inputSchema: { type: "object", properties: {} }, execute: async (i: unknown) => execute(i) }) as ToolDefinition;
const ctx = { vars: {}, callId: "c1" } as ToolExecutionContext;
const run = (t: ToolDefinition, input: unknown = {}) => (t.execute as (i: unknown, c: ToolExecutionContext) => Promise<unknown>)(input, ctx);

describe("createRunMeter", () => {
  it("names the first limit reached, and stays reached", () => {
    const c = clock();
    const m = createRunMeter({ maxMs: 1000, maxTokens: 100, maxSteps: 5, maxToolCalls: 3, now: c.now });
    expect(m.reached()).toBeNull();
    m.addUsage({ totalTokens: 100 });
    expect(m.reached()).toBe("tokens");
    c.tick(5000);
    expect(m.reached()).toBe("tokens"); // time is later, but the first reason is kept
    expect(m.snapshot()).toEqual({ ms: 5000, tokens: 100, steps: 0, toolCalls: 0 });
  });

  it("counts time, steps and tool calls", () => {
    const c = clock();
    const time = createRunMeter({ maxMs: 1000, now: c.now });
    c.tick(999);
    expect(time.reached()).toBeNull();
    c.tick(1);
    expect(time.reached()).toBe("time");
    const steps = createRunMeter({ maxSteps: 2 });
    steps.addStep();
    steps.addStep();
    expect(steps.reached()).toBe("steps");
    const calls = createRunMeter({ maxToolCalls: 1 });
    calls.addToolCall();
    expect(calls.reached()).toBe("tool-calls");
  });

  it("runs limits of the host's own, by name, and survives a rule that throws", () => {
    const m = createRunMeter({
      limits: {
        broken: () => {
          throw new Error("bad rule");
        },
        "many-reads": (s) => s.toolCalls >= 2,
      },
    });
    expect(m.reached()).toBeNull();
    m.addToolCall();
    m.addToolCall();
    expect(m.reached()).toBe("many-reads");
  });

  it("reads tokens from a total, or input plus output, and ignores nonsense", () => {
    expect(usageTokens({ totalTokens: 7, inputTokens: 100 })).toBe(7);
    expect(usageTokens({ inputTokens: 3, outputTokens: 4 })).toBe(7);
    expect(usageTokens(undefined)).toBe(0);
    expect(usageTokens({ totalTokens: Number.NaN })).toBe(0);
    expect(usageTokens({ totalTokens: -5 })).toBe(0);
  });

  it("refuses a limit that is not above 0", () => {
    expect(() => createRunMeter({ maxMs: 0 })).toThrow(RangeError);
    expect(() => createRunMeter({ maxTokens: Number.NaN })).toThrow(RangeError);
  });
});

describe("wrapUpTools", () => {
  it("runs tools until a limit is reached, then answers every call with the note, and does not run the tool", async () => {
    const meter = createRunMeter({ maxToolCalls: 2 });
    let runs = 0;
    const [t] = wrapUpTools([tool("search", () => (++runs, { found: 1 }))], meter);
    expect(await run(t!)).toEqual({ found: 1 });
    expect(await run(t!)).toEqual({ found: 1 });
    const refused = await run(t!);
    expect(refused).toEqual({ output: { budgetReached: true, reason: "tool-calls", note: DEFAULT_WRAP_UP_NOTE } });
    expect(runs).toBe(2);
  });

  it("takes the host's note, as text or from the reason, and reports the first refusal once", async () => {
    const meter = createRunMeter({ maxTokens: 1 });
    meter.addUsage({ totalTokens: 5 });
    const seen: string[] = [];
    const [t] = wrapUpTools([tool("a")], meter, { note: (r) => `stop (${r})`, onWrapUp: (i) => seen.push(`${i.tool}:${i.reason}:${i.snapshot.tokens}`) });
    expect(await run(t!)).toMatchObject({ output: { note: "stop (tokens)" } });
    await run(t!);
    expect(seen).toEqual(["a:tokens:5"]);
    const [u] = wrapUpTools([tool("a")], meter, { note: "fixed" });
    expect(await run(u!)).toMatchObject({ output: { note: "fixed" } });
  });

  it("lets named tools finish a few times after the limit, and marks what they return", async () => {
    const meter = createRunMeter({ maxToolCalls: 1 });
    const [read, save] = wrapUpTools([tool("read"), tool("save", () => ({ saved: true }))], meter, { allow: ["save"], allowCalls: 2 });
    await run(read!);
    expect(await run(read!)).toMatchObject({ output: { budgetReached: true } });
    expect(await run(save!)).toEqual({ saved: true, budgetNote: DEFAULT_FINISHING_NOTE });
    expect(await run(save!)).toMatchObject({ saved: true });
    expect(await run(save!)).toMatchObject({ output: { budgetReached: true } }); // the third is refused
  });

  it("marks the output of a tool that answers with a result object, and leaves a string result alone", async () => {
    const meter = createRunMeter({ maxSteps: 1 });
    meter.addStep();
    const [a, b] = wrapUpTools([tool("a", () => ({ output: { done: 1 } })), tool("b", () => "text")], meter, { allow: (t) => true, allowedNote: "last" });
    expect(await run(a!)).toEqual({ output: { done: 1, budgetNote: "last" } });
    expect(await run(b!)).toBe("text");
  });

  it("leaves a tool the host runs as it is, and passes the tool's other fields through", () => {
    const hostTool = { name: "pick", description: "", side: "read", inputSchema: { type: "object" } } as ToolDefinition;
    const [h] = wrapUpTools([hostTool], createRunMeter());
    expect(h).toBe(hostTool);
    const real = { ...tool("a"), description: "keeps this", side: "confirm" } as ToolDefinition;
    expect(wrapUpTools([real], createRunMeter())[0]).toMatchObject({ name: "a", description: "keeps this", side: "confirm" });
  });
});

function streaming(steps: StreamEvent[][]) {
  let i = 0;
  const provider: Provider = {
    id: "fake",
    label: "Fake",
    capabilities: {} as Provider["capabilities"],
    transport: {} as Transport,
    async generate() {
      throw new Error("not used");
    },
    async *stream() {
      yield* steps[Math.min(i++, steps.length - 1)] as StreamEvent[];
    },
  };
  return provider;
}

describe("withUsageMeter", () => {
  it("counts a step per model call and the last usage each call reported", async () => {
    const meter = createRunMeter();
    const p = withUsageMeter(
      streaming([
        [{ type: "usage", usage: { totalTokens: 10 } }, { type: "usage", usage: { totalTokens: 30 } }, { type: "finish", finishReason: "stop" }],
        [{ type: "finish", finishReason: "stop", usage: { inputTokens: 5, outputTokens: 5 } }],
      ]),
      meter,
    );
    for (let i = 0; i < 2; i++) for await (const _ of p.stream({ model: "m", messages: [] })) void _;
    expect(meter.snapshot()).toMatchObject({ steps: 2, tokens: 40 });
  });

  it("still counts what a broken stream had reported", async () => {
    const meter = createRunMeter();
    const broken: Provider = {
      ...streaming([]),
      async *stream() {
        yield { type: "usage", usage: { totalTokens: 12 } } as StreamEvent;
        throw new Error("connection reset");
      },
    };
    await expect((async () => { for await (const _ of withUsageMeter(broken, meter).stream({ model: "m", messages: [] })) void _; })()).rejects.toThrow("reset");
    expect(meter.snapshot()).toMatchObject({ steps: 1, tokens: 12 });
  });
});

// ── in a real run ────────────────────────────────────────────────────────────

function mockTransport(responses: unknown[]): Transport & { sent: TransportRequest[] } {
  const sent: TransportRequest[] = [];
  let i = 0;
  return {
    kind: "custom",
    credentialSafe: true,
    sent,
    async fetch(req: TransportRequest): Promise<Response> {
      sent.push(req);
      const body = responses[Math.min(i++, responses.length - 1)];
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    },
  };
}
const reply = (output: unknown[], total = 15) => ({ id: "r", object: "response", created_at: 0, model: "m", status: "completed", output, usage: { input_tokens: total - 5, output_tokens: 5, total_tokens: total } });
const text = (t: string) => reply([{ type: "message", role: "assistant", content: [{ type: "output_text", text: t }] }]);
const call = (name: string, callId: string) => reply([{ type: "function_call", call_id: callId, name, arguments: "{}" }]);

describe("a run with a meter", () => {
  it("wraps up when the tokens are spent: the tool says answer now and the model gives its answer", async () => {
    const transport = mockTransport([call("lookup", "toolu_a"), call("lookup", "toolu_b"), call("lookup", "toolu_c"), text("Here is what I have.")]);
    const meter = createRunMeter({ maxTokens: 30 });
    let executed = 0;
    const lookup = tool("lookup", () => (++executed, { found: true }));
    const events: RunEvent[] = [];
    for await (const e of runAgent([userMessage("Find everything.")], {
      provider: withUsageMeter(createOpenAIProvider({ transport, dialect: "responses" }), meter),
      model: "m",
      contextBuilder: new ContextBuilder({ contextWindow: 32_000 }),
      tools: new ToolRegistry().registerAll(wrapUpTools([lookup], meter), ["observer"]),
      toolResolution: { presets: ["observer"] },
      mode: "sync",
    })) events.push(e);

    expect(executed).toBe(1); // 15 tokens after the first model call; the second call's usage makes 30, so its tool is refused
    const results = events.flatMap((e) => (e.type === "tool-result" ? [e.output] : []));
    expect(results).toHaveLength(3);
    expect(results[0]).toEqual({ found: true });
    expect(results[1]).toMatchObject({ budgetReached: true, reason: "tokens" });
    expect(results[2]).toMatchObject({ budgetReached: true, reason: "tokens" });
    expect(events.at(-1)).toMatchObject({ type: "run-finish", finishReason: "stop" });
    expect(meter.snapshot()).toMatchObject({ steps: 4, tokens: 60, toolCalls: 1 });
  });

  it("composes with anonymous ids: the run, its events and its stored messages never hold the vendor's ids", async () => {
    const transport = mockTransport([call("lookup", "toolu_secret_1"), text("Done.")]);
    const meter = createRunMeter();
    const events: RunEvent[] = [];
    const base = createOpenAIProvider({ transport, dialect: "responses" });
    for await (const e of runAgent([userMessage("Go.")], {
      provider: withAnonymousCallIds(withUsageMeter(base, meter), { key: "run-1" }),
      model: "m",
      contextBuilder: new ContextBuilder({ contextWindow: 32_000 }),
      tools: new ToolRegistry().registerAll(wrapUpTools([tool("lookup")], meter), ["observer"]),
      toolResolution: { presets: ["observer"] },
      mode: "sync",
    })) events.push(e);
    const json = JSON.stringify(events);
    expect(json).not.toContain("toolu_secret_1");
    expect(events.find((e) => e.type === "tool-call")).toMatchObject({ callId: expect.stringMatching(/^tc_[a-z2-7]{16}$/) });
    // the second request carries the anonymous id back to the provider, on both the call and its result
    const second = JSON.stringify(transport.sent[1]?.body);
    expect(second.match(/tc_[a-z2-7]{16}/g)).toHaveLength(2);
  });
});
