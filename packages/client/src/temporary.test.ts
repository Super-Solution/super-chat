// Temporary chat: memory neither read nor written, memory tools hidden, thread not saved.

import { describe, expect, it } from "vitest";
import {
  ContextBuilder,
  ToolRegistry,
  createMemoryMemoryStore,
  createMemorySource,
  createMemoryThreadStore,
  createOpenAIProvider,
  createRecallTool,
  createRememberTool,
  isTemporaryChat,
  type RunConfig,
  type Transport,
} from "@supersolutions/super-harness-core";
import { AgentClient, type TurnContext } from "./client.js";

const respondText = (text: string) => ({
  id: "resp_1",
  object: "response",
  created_at: 0,
  model: "gpt-5.2",
  status: "completed",
  output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
  usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
});

/** A transport that answers with text and records each request body. */
function recording() {
  const bodies: Record<string, unknown>[] = [];
  const transport: Transport = {
    kind: "custom",
    credentialSafe: true,
    async fetch(req) {
      bodies.push((req.body ?? {}) as Record<string, unknown>);
      return new Response(JSON.stringify(respondText("ok")), { status: 200, headers: { "content-type": "application/json" } });
    },
  };
  return { transport, bodies };
}

async function setup(over: Partial<ConstructorParameters<typeof AgentClient>[0]> = {}) {
  const memory = createMemoryMemoryStore();
  await memory.set("name", "Ann");
  const tools = new ToolRegistry().registerAll([createRememberTool(memory), createRecallTool(memory)], ["base"]);
  const { transport, bodies } = recording();
  const threadStore = createMemoryThreadStore();
  const client = new AgentClient({
    provider: createOpenAIProvider({ transport, dialect: "responses" }),
    model: "gpt-5.2",
    contextBuilder: new ContextBuilder({ identity: "Test.", contextWindow: 32_000, sources: [createMemorySource(memory)] }),
    tools,
    toolResolution: { presets: ["base"] },
    mode: "sync",
    threadStore,
    vars: { userId: "u1" },
    ...over,
  });
  return { client, memory, bodies, threadStore };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const toolNames = (body: Record<string, unknown>) => ((body.tools as { name: string }[] | undefined) ?? []).map((t) => t.name);

describe("temporary chat", () => {
  it("a regular chat reads memory, offers the memory tools and is saved", async () => {
    const { client, bodies, threadStore } = await setup();
    await client.send("hi");
    await flush();
    expect(JSON.stringify(bodies[0]!.instructions)).toContain("name: Ann");
    expect(toolNames(bodies[0]!)).toEqual(expect.arrayContaining(["remember", "recallMemory"]));
    expect(await threadStore.list()).toHaveLength(1);
  });

  it("injects no memory, hides the memory tools and saves nothing", async () => {
    const { client, bodies, threadStore } = await setup({ temporary: true });
    expect(client.temporary).toBe(true);
    await client.send("hi");
    await flush();
    expect(JSON.stringify(bodies[0]!.instructions ?? "")).not.toContain("Ann");
    expect(toolNames(bodies[0]!)).not.toContain("remember");
    expect(toolNames(bodies[0]!)).not.toContain("recallMemory");
    expect(await threadStore.list()).toEqual([]);
    expect(client.store.get().messages).toHaveLength(2);
  });

  it("marks the run's vars and the runner's turn, keeping the host's vars", async () => {
    const seen: { config: RunConfig; turn: TurnContext }[] = [];
    const { client } = await setup({
      temporary: true,
      runner: async function* (_messages, config, turn) {
        seen.push({ config, turn });
      },
    });
    await client.send("hi");
    expect(seen[0]!.turn.temporary).toBe(true);
    expect(isTemporaryChat(seen[0]!.config.vars)).toBe(true);
    expect(seen[0]!.config.vars?.userId).toBe("u1");
    expect(seen[0]!.config.toolResolution.deny).toEqual(["remember", "recallMemory"]);
  });

  it("hides the host's own tool names, on top of its deny list", async () => {
    let resolution: RunConfig["toolResolution"] | undefined;
    const { client } = await setup({
      temporary: true,
      toolResolution: { presets: ["base"], deny: ["x"] },
      temporaryChat: { hideTools: ["myRemember"] },
      runner: async function* (_m, config) {
        resolution = config.toolResolution;
      },
    });
    await client.send("hi");
    expect(resolution?.deny).toEqual(["x", "myRemember"]);
  });

  it("saves a temporary chat, marked, when the host asks", async () => {
    const { client, threadStore } = await setup({ temporary: true, temporaryChat: { persist: true } });
    await client.send("hi");
    await flush();
    const [meta] = await threadStore.list();
    expect(meta?.temporary).toBe(true);
    // Opening it again comes back temporary.
    client.newThread({ temporary: false });
    expect(client.temporary).toBe(false);
    await client.openThread(meta!.id);
    expect(client.temporary).toBe(true);
  });

  it("flips an empty thread in place, and starts a new thread when there are messages", async () => {
    const { client } = await setup();
    const id = client.store.get().id;
    client.setTemporary(true);
    expect(client.store.get().id).toBe(id);
    expect(client.temporary).toBe(true);
    await client.send("secret");
    client.setTemporary(false);
    expect(client.temporary).toBe(false);
    expect(client.store.get().id).not.toBe(id);
    expect(client.store.get().messages).toEqual([]);
  });

  it("carries the mode into newThread() unless told otherwise", async () => {
    const { client } = await setup({ temporary: true });
    client.newThread();
    expect(client.temporary).toBe(true);
    client.newThread({ temporary: false });
    expect(client.temporary).toBe(false);
  });

  it("the remember tool refuses and recall finds nothing, whatever the tool is called", async () => {
    const memory = createMemoryMemoryStore();
    await memory.set("a", "1");
    const ctx = { vars: { "superchat.temporary": true }, callId: "c" } as never;
    const remember = createRememberTool(memory, { name: "keep" });
    const result = (await remember.execute!({ key: "b", value: "2" }, ctx)) as { output: { ok: boolean }; failure: string };
    expect(result.output.ok).toBe(false);
    expect(result.failure).toBe("denied");
    expect((await memory.list()).map((e) => e.key)).toEqual(["a"]);
    const forget = (await remember.execute!({ key: "a", value: null }, ctx)) as { output: { ok: boolean } };
    expect(forget.output.ok).toBe(false);
    expect(await memory.list()).toHaveLength(1);
    expect(await createRecallTool(memory).execute!({}, ctx)).toEqual({ memories: [], temporary: true });
    expect(await createMemorySource(memory).run({ messages: [], query: "", vars: { "superchat.temporary": true } })).toEqual({});
  });
});

describe("onTurnComplete", () => {
  it("is told about a finished turn on a later tick, with its messages and vars", async () => {
    const seen: import("./client.js").CompletedTurn[] = [];
    const { client } = await setup({ onTurnComplete: (t) => seen.push(t) });
    await client.send("hello");
    expect(seen).toEqual([]);
    await flush();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ kind: "send", temporary: false, threadId: client.store.get().id, vars: { userId: "u1" } });
    expect(seen[0]!.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("says when the turn was temporary, so an extractor leaves it alone", async () => {
    const seen: boolean[] = [];
    const { client } = await setup({ temporary: true, onTurnComplete: (t) => seen.push(t.temporary && isTemporaryChat(t.vars)) });
    await client.send("hello");
    await flush();
    expect(seen).toEqual([true]);
  });

  it("is not called for a failed turn, and a throwing hook harms nothing", async () => {
    const calls: string[] = [];
    const { client } = await setup({
      runner: async function* () {
        throw new Error("boom");
      },
      onTurnComplete: () => void calls.push("x"),
    });
    await client.send("hello");
    await flush();
    expect(calls).toEqual([]);
    const { client: ok } = await setup({
      onTurnComplete: () => {
        throw new Error("hook");
      },
    });
    await ok.send("hello");
    await flush();
    expect(ok.store.get().status).toBe("done");
  });
});
