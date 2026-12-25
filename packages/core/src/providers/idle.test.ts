import { describe, expect, it, vi } from "vitest";
import { AgentError } from "../errors.js";
import { withIdleTimeout, type IdleInfo } from "./idle.js";
import type { GenerateResult, Provider, StreamEvent } from "./types.js";
import type { Transport } from "../transport/types.js";

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(new Error("aborted"))), { once: true });
  });

/** A provider whose stream yields `script`: a number waits that many ms, an event is sent. */
function scripted(script: (StreamEvent | number)[], opts: { ignoreSignal?: boolean } = {}) {
  const state = { signals: [] as (AbortSignal | undefined)[], returned: 0 };
  const provider: Provider = {
    id: "fake",
    label: "Fake",
    capabilities: {} as Provider["capabilities"],
    transport: {} as Transport,
    async generate(_req, o): Promise<GenerateResult> {
      state.signals.push(o?.signal);
      await sleep(80, opts.ignoreSignal ? undefined : o?.signal);
      return { parts: [], finishReason: "stop", usage: {}, modelId: "m" };
    },
    stream(_req, o): AsyncIterable<StreamEvent> {
      state.signals.push(o?.signal);
      return {
        [Symbol.asyncIterator]() {
          let i = 0;
          return {
            async next() {
              const item = script[i++];
              if (item === undefined) return { done: true as const, value: undefined };
              if (typeof item === "number") {
                await sleep(item, opts.ignoreSignal ? undefined : o?.signal);
                return this.next();
              }
              return { done: false as const, value: item };
            },
            async return() {
              state.returned++;
              return { done: true as const, value: undefined };
            },
          };
        },
      };
    },
  };
  return { provider, state };
}
const text = (delta: string): StreamEvent => ({ type: "text-delta", delta });
const request = { model: "m", messages: [] };
async function collect(p: Provider) {
  const out: StreamEvent[] = [];
  for await (const e of p.stream(request)) out.push(e);
  return out;
}

describe("withIdleTimeout", () => {
  it("passes a stream through untouched when it keeps talking", async () => {
    const { provider } = scripted([text("a"), 5, text("b"), 5, { type: "finish", finishReason: "stop" }]);
    const events = await collect(withIdleTimeout(provider, { idleMs: 60 }));
    expect(events.map((e) => e.type)).toEqual(["text-delta", "text-delta", "finish"]);
  });

  it("cuts a stream that goes silent, with a retryable timeout, and aborts the call", async () => {
    const { provider, state } = scripted([text("a"), 500, text("never")]);
    const idle: IdleInfo[] = [];
    const wrapped = withIdleTimeout(provider, { idleMs: 30, onIdle: (i) => idle.push(i) });
    const seen: StreamEvent[] = [];
    let error: unknown;
    try {
      for await (const e of wrapped.stream(request)) seen.push(e);
    } catch (e) {
      error = e;
    }
    expect(seen).toHaveLength(1);
    expect(error).toBeInstanceOf(AgentError);
    expect((error as AgentError).kind).toBe("timeout");
    expect((error as AgentError).retryable).toBe(true);
    expect((error as AgentError).detail).toMatchObject({ idle: true, idleMs: 30, events: 1 });
    expect(idle).toEqual([{ provider: "fake", model: "m", idleMs: 30, events: 1 }]);
    expect(state.signals[0]?.aborted).toBe(true);
  });

  it("cuts a provider that ignores its signal, without waiting for it", async () => {
    const { provider } = scripted([500, text("late")], { ignoreSignal: true });
    const started = Date.now();
    await expect(collect(withIdleTimeout(provider, { idleMs: 30 }))).rejects.toMatchObject({ kind: "timeout" });
    expect(Date.now() - started).toBeLessThan(300);
  });

  it("allows a longer wait for the first event", async () => {
    const { provider } = scripted([60, text("a"), { type: "finish", finishReason: "stop" }]);
    const events = await collect(withIdleTimeout(provider, { idleMs: 30, firstEventMs: 200 }));
    expect(events).toHaveLength(2);
    const slow = scripted([120, text("a")]);
    const error = await collect(withIdleTimeout(slow.provider, { idleMs: 200, firstEventMs: 30 })).catch((e) => e);
    expect(error).toMatchObject({ kind: "timeout", detail: { events: 0 } });
    expect((error as AgentError).message).toContain("did not start answering");
  });

  it("takes the limit from the request when idleMs is a function", async () => {
    const { provider } = scripted([50, text("a")]);
    const wrapped = withIdleTimeout(provider, { idleMs: (r) => (r.model === "slow" ? 300 : 20) });
    await expect(collect(wrapped)).rejects.toMatchObject({ kind: "timeout" });
    const events: StreamEvent[] = [];
    for await (const e of wrapped.stream({ model: "slow", messages: [] })) events.push(e);
    expect(events).toHaveLength(1);
  });

  it("follows the caller's own abort", async () => {
    const { provider, state } = scripted([500, text("x")]);
    const ac = new AbortController();
    const it = withIdleTimeout(provider, { idleMs: 1000 }).stream(request, { signal: ac.signal })[Symbol.asyncIterator]();
    const pending = it.next().catch((e) => e);
    setTimeout(() => ac.abort(), 10);
    const result = await pending;
    expect(result).toBeInstanceOf(Error);
    expect(state.signals[0]?.aborted).toBe(true);
  });

  it("closes the inner stream when the consumer stops early", async () => {
    const { provider, state } = scripted([text("a"), text("b")]);
    for await (const _ of withIdleTimeout(provider, { idleMs: 100 }).stream(request)) {
      void _;
      break;
    }
    expect(state.returned).toBe(1);
  });

  it("limits a non-streaming call only when generateMs is set", async () => {
    const { provider } = scripted([]);
    await expect(withIdleTimeout(provider, { idleMs: 10 }).generate(request)).resolves.toMatchObject({ finishReason: "stop" });
    await expect(withIdleTimeout(provider, { idleMs: 10, generateMs: 20 }).generate(request)).rejects.toMatchObject({ kind: "timeout" });
  });

  it("keeps the provider's own identity, and a throwing logger changes nothing", async () => {
    const { provider } = scripted([500]);
    const onIdle = vi.fn(() => {
      throw new Error("logger down");
    });
    const wrapped = withIdleTimeout(provider, { idleMs: 20, onIdle });
    expect(wrapped.id).toBe("fake");
    await expect(collect(wrapped)).rejects.toMatchObject({ kind: "timeout" });
    expect(onIdle).toHaveBeenCalledOnce();
  });

  it("refuses a limit that is not a positive number", () => {
    const { provider } = scripted([]);
    expect(() => withIdleTimeout(provider, { idleMs: 0 })).toThrow(RangeError);
    expect(() => withIdleTimeout(provider, { idleMs: 10, firstEventMs: -1 })).toThrow(RangeError);
  });
});

describe("withIdleTimeout in a run", () => {
  it("ends a run whose model went silent with a timeout error, instead of waiting for the transport", async () => {
    const { runAgent } = await import("../runtime/run.js");
    const { ContextBuilder } = await import("../context/builder.js");
    const { ToolRegistry } = await import("../tools/registry.js");
    const { userMessage } = await import("../content/parts.js");
    const { provider: base } = scripted([{ type: "start", modelId: "m" }, text("Part of an answer"), 5_000]);
    const provider: Provider = { ...base, capabilities: { streaming: true } as Provider["capabilities"] };
    const events = [];
    const started = Date.now();
    for await (const e of runAgent([userMessage("hi")], {
      provider: withIdleTimeout(provider, { idleMs: 40 }),
      model: "m",
      contextBuilder: new ContextBuilder({ contextWindow: 32_000 }),
      tools: new ToolRegistry(),
      toolResolution: { presets: [] },
      mode: "stream",
    })) events.push(e);
    expect(Date.now() - started).toBeLessThan(1500);
    const last = events.at(-1) as { type: string; finishReason?: string };
    expect(last.type).toBe("run-finish");
    expect(last.finishReason).toBe("error");
    const error = events.find((e) => e.type === "error") as { error?: { kind?: string; retryable?: boolean } } | undefined;
    expect(error?.error?.kind).toBe("timeout");
  });
});
