// Durable runs: the log has no gaps, a follower can rejoin anywhere, and a run survives its worker.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ContextBuilder,
  initialRunState,
  reduceRunEvent,
  ToolRegistry,
  type Message,
  type Provider,
  type StreamEvent,
  type ToolDefinition,
} from "@supersolutions/super-chat-core";
import { createMemoryRunStore, type LoggedRunEvent, type RunStore } from "./run-store.js";
import { createRunHandler, createRunHost, RunBusyError, type RunHost, type RunHostOptions } from "./runs.js";

/** One model call: the text it streams, the tools it asks for, and whether it then never finishes. */
type Turn = { text?: string; calls?: { callId: string; name: string; input: unknown }[]; hang?: boolean };

/** A model that answers from a script shared by every host, so a takeover reads the next entry. */
function script(turns: Turn[]) {
  let asked = 0;
  const provider: Provider = {
    id: "script",
    label: "script",
    capabilities: { streaming: true, backgroundJobs: false, resumableStreams: false, tools: true, parallelToolCalls: true, images: false, files: false, audio: false, reasoning: false, strictJsonSchema: false, serverSideHistory: false, fileUpload: false },
    transport: { kind: "custom", credentialSafe: true, fetch: async () => { throw new Error("no network"); } } as never,
    generate: async () => { throw new Error("sync not used"); },
    async *stream(_request, options): AsyncGenerator<StreamEvent> {
      const turn = turns[asked++];
      if (!turn) throw new Error("the script has no more turns");
      yield { type: "start", modelId: "script-1" };
      if (turn.text) yield { type: "text-delta", delta: turn.text };
      for (const call of turn.calls ?? []) {
        yield { type: "tool-call-start", callId: call.callId, name: call.name };
        yield { type: "tool-call-end", ...call };
      }
      if (turn.hang) {
        await new Promise((_, reject) => {
          const stop = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          if (options?.signal?.aborted) stop();
          options?.signal?.addEventListener("abort", stop);
        });
      }
      yield { type: "finish", finishReason: turn.calls?.length ? "tool-calls" : "stop", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } };
    },
  };
  return { provider, asked: () => asked };
}

const tool = (name: string, ran: unknown[], extra: Partial<ToolDefinition> = {}): ToolDefinition => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: {} },
  execute: (input) => {
    ran.push(input);
    return { output: { ok: true } };
  },
  ...extra,
});

const question: Message = { id: "u1", role: "user", parts: [{ type: "text", text: "Do it" }], createdAt: 0 };

const hosts: RunHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
});

function host(store: RunStore, provider: Provider, tools: ToolDefinition[] = [], extra: Partial<RunHostOptions> = {}) {
  const made = createRunHost({
    store,
    pollMs: 10,
    flushMs: 2,
    leaseMs: 120,
    onError: () => {},
    prepare: () => ({
      provider,
      model: "script-1",
      contextBuilder: new ContextBuilder({ identity: "test", contextWindow: 32_000 }),
      tools: new ToolRegistry().registerAll(tools, ["all"]),
      toolResolution: { presets: ["all"] },
    }),
    ...extra,
  });
  hosts.push(made);
  return made;
}

/** A store a worker can be cut off from, as a killed process is: its lease then runs out on its own. */
function mortal(store: RunStore) {
  let dead = false;
  const gone = () => {
    if (dead) throw new Error("this process is dead");
  };
  const wrapped: RunStore = {
    ...store,
    claim: async (...args) => (dead ? undefined : store.claim(...args)),
    beat: async (...args) => (gone(), store.beat(...args)),
    append: async (...args) => (gone(), store.append(...args)),
    finish: async (...args) => (gone(), store.finish(...args)),
    release: async (...args) => (gone(), store.release(...args)),
  };
  return { store: wrapped, kill: () => void (dead = true) };
}

async function collect(run: RunHost, id: string, after = 0): Promise<LoggedRunEvent[]> {
  const out: LoggedRunEvent[] = [];
  for await (const logged of run.follow("ann", id, { after })) out.push(logged);
  return out;
}

const fold = (log: LoggedRunEvent[]) => log.reduce((state, { event }) => reduceRunEvent(state, event), initialRunState("", "stream"));
const textOf = (parts: { type: string; text?: string }[]) => parts.filter((p) => p.type === "text").map((p) => p.text).join("");

/** Follow until an event of this type, without ending the run. */
async function until(run: RunHost, id: string, found: (logged: LoggedRunEvent) => boolean): Promise<LoggedRunEvent> {
  for await (const logged of run.follow("ann", id)) if (found(logged)) return logged;
  throw new Error("the run ended first");
}

const turn = { threadId: "t1", messages: [question] };

describe("a durable run", () => {
  it("logs every event under its own id, numbered without gaps, and saves the answer before telling followers", async () => {
    const saved: string[] = [];
    let finishLogged = true;
    const store = createMemoryRunStore();
    const run = host(store, script([{ text: "Hello there" }]).provider, [], {
      onFinish: async ({ id, state, status, threadId }) => {
        finishLogged = (await store.read(id, 0, 500)).some((l) => l.event.type === "run-finish");
        saved.push(`${threadId}:${status}:${textOf(state.parts)}`);
      },
    });
    run.work();
    const { id } = await run.start("ann", turn);
    const log = await collect(run, id);

    expect(log.map((l) => l.seq)).toEqual(log.map((_, i) => i + 1));
    expect(log[0]!.event).toMatchObject({ type: "run-start", runId: id });
    expect(log.at(-1)!.event).toMatchObject({ type: "run-finish", runId: id, finishReason: "stop" });
    expect(log.some((l) => l.event.type === "context-built" || l.event.type === "metering")).toBe(false);
    expect(textOf(fold(log).parts)).toBe("Hello there");
    expect(saved).toEqual(["t1:done:Hello there"]);
    expect(finishLogged).toBe(false);
    expect(await run.active("ann", "t1")).toBeUndefined();

    // A follower that had seen the first two gets exactly the rest.
    expect(await collect(run, id, 2)).toEqual(log.slice(2));
  });

  it("allows one unfinished run per thread and shows nothing to anyone else", async () => {
    const run = host(createMemoryRunStore(), script([]).provider);
    const { id } = await run.start("ann", turn);
    await expect(run.start("ann", turn)).rejects.toThrow(RunBusyError);
    await expect(run.start("bob", turn)).resolves.toBeDefined();

    expect(await run.active("bob", "t1")).not.toEqual({ id });
    expect(await run.snapshot("bob", id)).toBeUndefined();
    expect(await run.cancel("bob", id)).toBe(false);
    expect(await run.respond("bob", id, { cardId: "c", callId: "x", kind: "confirm", type: "confirm", at: 0 })).toBe(false);
    const seen: unknown[] = [];
    for await (const logged of run.follow("bob", id)) seen.push(logged);
    expect(seen).toEqual([]);
  });

  it("is continued by another worker when one dies: finished tools are not run again and no text repeats", async () => {
    const ran: unknown[] = [];
    const model = script([
      { text: "Looking. ", calls: [{ callId: "c1", name: "lookup", input: { q: 1 } }] },
      { text: "The answer is", hang: true },
      { text: "The answer is 42." },
    ]);
    const store = createMemoryRunStore();
    const first = mortal(store);
    const a = host(first.store, model.provider, [tool("lookup", ran)]);
    const b = host(store, model.provider, [tool("lookup", ran)]);
    a.work();
    const { id } = await a.start("ann", turn);
    await until(a, id, (l) => l.event.type === "text-delta" && l.event.delta === "The answer is");

    first.kill();
    b.work();
    const log = await collect(b, id);

    expect(ran).toEqual([{ q: 1 }]);
    expect(model.asked()).toBe(3);
    expect(log.map((l) => l.seq)).toEqual(log.map((_, i) => i + 1));
    expect(log.some((l) => l.event.type === "run-snapshot")).toBe(true);
    const state = fold(log);
    expect(textOf(state.parts)).toBe("Looking. The answer is 42.");
    expect(state.parts.map((p) => p.type)).toEqual(["text", "tool-call", "tool-result", "text"]);
    expect(state.parts[1]).toMatchObject({ status: "done" });
    expect(state.status).toBe("done");
    expect(state.runId).toBe(id);
  });

  it("hands its runs back on stop, so another worker continues at once", async () => {
    const model = script([{ text: "Half", hang: true }, { text: "Whole." }]);
    const store = createMemoryRunStore();
    const a = host(store, model.provider, [], { leaseMs: 60_000 });
    const b = host(store, model.provider, [], { leaseMs: 60_000 });
    a.work();
    const { id } = await a.start("ann", turn);
    await until(a, id, (l) => l.event.type === "text-delta");
    await a.stop();
    b.work();
    const state = fold(await collect(b, id));
    expect(textOf(state.parts)).toBe("Whole.");
    expect(state.status).toBe("done");
  });

  it("waits on a card through a takeover, takes one answer, and runs the approved tool once", async () => {
    const ran: unknown[] = [];
    const send = tool("send", ran, { side: "confirm" });
    const model = script([{ calls: [{ callId: "c1", name: "send", input: {} }] }, { text: "Sent." }]);
    const store = createMemoryRunStore();
    const first = mortal(store);
    const a = host(first.store, model.provider, [send]);
    const b = host(store, model.provider, [send]);
    a.work();
    const { id } = await a.start("ann", turn);
    await until(a, id, (l) => l.event.type === "awaiting-user");
    await vi.waitFor(async () => expect((await a.snapshot("ann", id))!.status).toBe("waiting"));
    first.kill();
    b.work();
    // The second worker announces the card again.
    await until(b, id, (l) => l.event.type === "run-snapshot");
    await vi.waitFor(async () => expect((await b.snapshot("ann", id))!.pendingCard).toBeDefined());
    expect(ran).toEqual([]);

    const answer = { cardId: (await b.snapshot("ann", id))!.pendingCard!.id, callId: "c1", kind: "confirm", type: "confirm" as const, value: { confirmed: true }, at: 0 };
    expect(await b.respond("ann", id, answer)).toBe(true);
    expect(await b.respond("ann", id, answer)).toBe(false);
    const state = fold(await collect(b, id));
    expect(ran).toHaveLength(1);
    expect(textOf(state.parts)).toBe("Sent.");
    expect(state.cards).toHaveLength(1);
    expect(state.pendingCard).toBeUndefined();
  });

  it("does not let an old yes approve a different question after a takeover", async () => {
    let attempt = 0;
    const done: string[] = [];
    const remove: ToolDefinition = {
      name: "remove",
      description: "remove",
      side: "confirm",
      confirmation: "tool",
      inputSchema: { type: "object", properties: {} },
      execute: async (_input, ctx) => {
        const file = `file-${++attempt}`; // what it would remove changes between the two attempts
        const answer = (await ctx.requestCard!({ kind: "confirm", title: `Remove ${file}?`, summary: [] })) as { confirmed?: boolean };
        if (!answer.confirmed) return { output: { removed: false } };
        if (attempt === 1) await new Promise(() => {}); // the worker dies before this is recorded
        done.push(file);
        return { output: { removed: true } };
      },
    };
    const model = script([{ calls: [{ callId: "c1", name: "remove", input: {} }] }, { text: "Done." }]);
    const store = createMemoryRunStore();
    const first = mortal(store);
    const a = host(first.store, model.provider, [remove]);
    const b = host(store, model.provider, [remove]);
    const yes = async (on: RunHost, id: string) => {
      const card = (await on.snapshot("ann", id))!.pendingCard!;
      return on.respond("ann", id, { cardId: card.id, callId: "c1", kind: "confirm", type: "confirm", at: 0 });
    };
    a.work();
    const { id } = await a.start("ann", turn);
    await until(a, id, (l) => l.event.type === "awaiting-user");
    expect(await b.respond("ann", id, { cardId: "made-up", callId: "c1", kind: "confirm", type: "confirm", at: 0 })).toBe(false);
    expect(await yes(a, id)).toBe(true);
    await vi.waitFor(() => expect(attempt).toBe(1));
    first.kill();
    b.work();

    await vi.waitFor(async () => expect((await b.snapshot("ann", id))!.pendingCard?.spec).toMatchObject({ title: "Remove file-2?" }));
    await new Promise((r) => setTimeout(r, 60));
    expect(done).toEqual([]);
    expect(await yes(b, id)).toBe(true);
    await collect(b, id);
    expect(done).toEqual(["file-2"]);
  });

  it("stops when asked, mid-answer or before a worker took it, and frees the thread", async () => {
    const statuses: string[] = [];
    const store = createMemoryRunStore();
    const run = host(store, script([{ text: "Never", hang: true }]).provider, [], { onFinish: ({ status }) => void statuses.push(status) });
    const queued = await run.start("ann", { ...turn, threadId: "t2" });
    expect(await run.cancel("ann", queued.id)).toBe(true);
    run.work();
    await collect(run, queued.id);
    expect(statuses).toEqual(["cancelled"]);

    const { id } = await run.start("ann", turn);
    await until(run, id, (l) => l.event.type === "text-delta");
    expect(await run.cancel("ann", id)).toBe(true);
    const state = fold(await collect(run, id));
    expect(state.finishReason).toBe("cancelled");
    expect(statuses).toEqual(["cancelled", "cancelled"]);
    expect(await run.cancel("ann", id)).toBe(false);
    await expect(run.start("ann", turn)).resolves.toBeDefined();
  });

  it("gives up after maxAttempts instead of retrying a broken run for ever", async () => {
    let prepared = 0;
    const run = host(createMemoryRunStore(), script([]).provider, [], {
      leaseMs: 30,
      maxAttempts: 2,
      prepare: () => {
        prepared += 1;
        throw new Error("no such model");
      },
    });
    run.work();
    const { id } = await run.start("ann", turn);
    const state = fold(await collect(run, id));
    expect(prepared).toBe(2);
    expect(state.finishReason).toBe("error");
    expect((await run.snapshot("ann", id))!.status).toBe("failed");
  });
});

describe("the run routes", () => {
  const setup = () => {
    const run = host(createMemoryRunStore(), script([{ text: "Hi" }]).provider);
    run.work();
    const handler = createRunHandler(run, {
      subject: (req) => req.headers.get("x-user") ?? false,
      turn: (body, subject) => (body.threadId === "t1" && subject === "ann" ? turn : new Response(null, { status: 404 })),
    });
    const call = (path: string, init: RequestInit = {}, user = "ann") =>
      handler(new Request(`http://app.test${path}`, { ...init, headers: { "x-user": user, ...init.headers } }));
    const post = (path: string, body: unknown, user = "ann", type = "application/json") =>
      call(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": type } }, user);
    return { run, call, post };
  };

  it("starts a turn and streams it as numbered events", async () => {
    const { call, post } = setup();
    const started = await post("/api/runs", { threadId: "t1", kind: "send", message: question });
    expect(started.status).toBe(201);
    const { id } = (await started.json()) as { id: string };

    const events = await call(`/api/runs/${id}/events?after=0`);
    expect(events.headers.get("content-type")).toBe("text/event-stream");
    const text = await events.text();
    expect(text.startsWith("id: 1\ndata: ")).toBe(true);
    expect(text).toContain('"type":"run-finish"');

    const snapshot = (await (await call(`/api/runs/${id}`)).json()) as { status: string; parts: unknown[] };
    expect(snapshot).toMatchObject({ status: "done", parts: [{ type: "text", text: "Hi" }] });
    expect((await call("/api/runs?threadId=t1")).status).toBe(204);
  });

  it("refuses the unsigned, another site's form, another person and a thread that is not theirs", async () => {
    const { call, post } = setup();
    const { id } = (await (await post("/api/runs", { threadId: "t1" })).json()) as { id: string };
    expect((await call(`/api/runs/${id}`, {}, "")).status).toBe(401);
    expect((await post("/api/runs", { threadId: "t1" }, "ann", "text/plain")).status).toBe(415);
    expect((await post("/api/runs", { threadId: "t1" }, "bob")).status).toBe(404);
    expect((await call(`/api/runs/${id}`, {}, "bob")).status).toBe(404);
    expect((await call(`/api/runs/${id}/events`, {}, "bob")).status).toBe(404);
    expect((await post(`/api/runs/${id}/cancel`, {}, "bob")).status).toBe(404);
    expect((await post(`/api/runs/${id}/respond`, { cardId: "k", callId: "c1", type: "confirm" }, "bob")).status).toBe(409);
    expect((await post(`/api/runs/${id}/respond`, { type: "confirm" })).status).toBe(400);
    expect((await call(`/api/runs/${id}/events`, { method: "DELETE" })).status).toBe(405);
  });
});
