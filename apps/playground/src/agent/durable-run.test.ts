// The two halves of a durable run together: `createRunRunner` (client) against `createRunHandler` (server), with
// the real loop, a scripted model and an in-memory store. It lives here because this is where both packages are
// allowed to meet.

import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentClient, createRunRunner, serverRunConfig, type AgentClientConfig, type RunRunnerOptions } from "@supersolutions/super-chat-client";
import {
  ContextBuilder,
  createMemoryThreadStore,
  ToolRegistry,
  type Message,
  type Provider,
  type StreamEvent,
  type ToolDefinition,
} from "@supersolutions/super-harness-core";
import { createMemoryRunStore, createRunHandler, createRunHost, type RunHost } from "@supersolutions/super-harness-server/host";

type Turn = { text?: string[]; call?: { callId: string; name: string; input: unknown }; hold?: Promise<void> };

function script(turns: Turn[]): Provider {
  let asked = 0;
  return {
    id: "script",
    label: "script",
    capabilities: { streaming: true, backgroundJobs: false, resumableStreams: false, tools: true, parallelToolCalls: true, images: false, files: false, audio: false, reasoning: false, strictJsonSchema: false, serverSideHistory: false, fileUpload: false },
    transport: { kind: "custom", credentialSafe: true, fetch: async () => { throw new Error("no network"); } } as never,
    generate: async () => { throw new Error("sync not used"); },
    async *stream(_request, options): AsyncGenerator<StreamEvent> {
      const turn = turns[asked++];
      if (!turn) throw new Error("the script has no more turns");
      yield { type: "start", modelId: "script-1" };
      for (const delta of turn.text ?? []) yield { type: "text-delta", delta };
      if (turn.call) {
        yield { type: "tool-call-start", callId: turn.call.callId, name: turn.call.name };
        yield { type: "tool-call-end", ...turn.call };
      }
      if (turn.hold) {
        await new Promise<void>((resolve, reject) => {
          const stop = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          if (options?.signal?.aborted) stop();
          options?.signal?.addEventListener("abort", stop);
          void turn.hold!.then(resolve);
        });
      }
      yield { type: "finish", finishReason: turn.call ? "tool-calls" : "stop", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } };
    },
  };
}

const hosts: RunHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
});

function app(turns: Turn[], tools: ToolDefinition[] = []) {
  const provider = script(turns);
  const host = createRunHost({
    store: createMemoryRunStore(),
    pollMs: 10,
    flushMs: 2,
    prepare: () => ({
      provider,
      model: "script-1",
      contextBuilder: new ContextBuilder({ identity: "test", contextWindow: 32_000 }),
      tools: new ToolRegistry().registerAll(tools, ["all"]),
      toolResolution: { presets: ["all"] },
    }),
  });
  hosts.push(host);
  host.work();
  const handler = createRunHandler(host, {
    subject: () => "ann",
    turn: (body) => ({ threadId: body.threadId, messages: [body.message as Message] }),
  });
  const requests: string[] = [];
  const serve: typeof fetch = async (input, init) => {
    const request = new Request(input as string, init);
    requests.push(`${request.method} ${new URL(request.url).pathname}${new URL(request.url).search}`);
    return handler(request);
  };
  const client = (options: RunRunnerOptions = {}, extra: Partial<AgentClientConfig> = {}) =>
    new AgentClient(
      serverRunConfig({
        runner: createRunRunner({ url: "http://app.test/api/runs", fetch: serve, retryDelayMs: 5, ...options }),
        threadId: "t1",
        ...extra,
      }),
    );
  return { host, client, serve, requests };
}

const textOf = (message: Message | undefined) => (message?.parts ?? []).flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");

/** The same response, cut after its first `keep` events, as a dropped connection leaves it. */
function cut(response: Response, keep: number): Response {
  const reader = response.body!.getReader();
  let sent = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent === keep) {
          void reader.cancel();
          return controller.error(new TypeError("network connection lost"));
        }
        const { value, done } = await reader.read();
        if (done) return controller.close();
        sent += 1;
        controller.enqueue(value);
      },
    }),
    response,
  );
}

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

describe("a durable run followed by the client", () => {
  it("loses and repeats nothing when the connection drops", async () => {
    const { client, serve, requests } = app([{ text: ["One ", "two ", "three."] }]);
    let drops = 2;
    const flaky: typeof fetch = async (input, init) => {
      const response = await serve(input, init);
      return String(input).includes("/events") && drops-- > 0 ? cut(response, 2) : response;
    };
    const chat = client({ fetch: flaky });
    await chat.send("count");

    const s = chat.store.get();
    expect(s.status).toBe("done");
    expect(textOf(s.messages.at(-1))).toBe("One two three.");
    const follows = requests.filter((r) => r.includes("/events"));
    expect(follows).toHaveLength(3);
    expect(follows.map((r) => r.split("after=")[1])).toEqual(["0", "2", "4"]);
  });

  it("carries an approval to the server and the answer back", async () => {
    const ran: unknown[] = [];
    const send: ToolDefinition = {
      name: "send",
      description: "Send it.",
      side: "confirm",
      inputSchema: { type: "object", properties: {} },
      execute: (input) => {
        ran.push(input);
        return { output: { sent: true } };
      },
    };
    const { client } = app([{ call: { callId: "c1", name: "send", input: {} } }, { text: ["Sent."] }], [send]);
    const chat = client();
    const done = chat.send("send it");
    await vi.waitFor(() => expect(chat.pendingCard()).toBeDefined());
    const card = chat.pendingCard()!;
    chat.respond({ cardId: card.id, callId: card.callId!, kind: "confirm", type: "confirm", value: { confirmed: true }, at: Date.now() });
    await done;

    expect(ran).toHaveLength(1);
    expect(textOf(chat.store.get().messages.at(-1))).toBe("Sent.");
    expect(chat.store.get().status).toBe("done");
  });

  it("cancels the run on stop", async () => {
    const hold = gate();
    const { client, host } = app([{ text: ["Thinking"], hold: hold.wait }]);
    const chat = client();
    const done = chat.send("go");
    await vi.waitFor(() => expect(chat.store.get().run.parts).toHaveLength(1));
    chat.stop();
    await done;

    expect(chat.store.get().run.finishReason).toBe("cancelled");
    await vi.waitFor(async () => expect(await host.active("ann", "t1")).toBeUndefined());
  });

  it("picks the live turn up after a reload, card and all", async () => {
    const ran: unknown[] = [];
    const send: ToolDefinition = {
      name: "send",
      description: "Send it.",
      side: "confirm",
      inputSchema: { type: "object", properties: {} },
      execute: (input) => {
        ran.push(input);
        return { output: { sent: true } };
      },
    };
    const { client, host } = app([{ text: ["Ready. "], call: { callId: "c1", name: "send", input: {} } }, { text: ["Sent."] }], [send]);
    const threads = createMemoryThreadStore();
    const before = client({}, { threadStore: threads });
    void before.send("send it");
    await vi.waitFor(() => expect(before.pendingCard()).toBeDefined());
    // The tab goes away: leaving is not stopping, so the run waits on.
    await before.openThread("elsewhere");
    expect(await host.active("ann", "t1")).toBeDefined();

    const after = client({}, { threadStore: threads });
    const done = after.resume();
    await vi.waitFor(() => expect(after.pendingCard()).toBeDefined());
    const card = after.pendingCard()!;
    after.respond({ cardId: card.id, callId: card.callId!, kind: "confirm", type: "confirm", value: { confirmed: true }, at: Date.now() });
    await done;

    expect(ran).toHaveLength(1);
    expect(textOf(after.store.get().messages.at(-1))).toBe("Ready. Sent.");
  });

  it("has nothing to resume when no turn is running", async () => {
    const { client, requests } = app([]);
    const chat = client();
    await chat.resume();
    expect(requests).toEqual(["GET /api/runs?threadId=t1"]);
    expect(chat.store.get().messages).toEqual([]);
  });
});
