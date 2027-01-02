// A plugin's tools with the agent on a server: Super Harness declares them and waits, `createRunRunner` runs them here
// and answers. Both halves are real; only the model is scripted.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentClient, createRunRunner, serverRunConfig } from "@supersolutions/super-chat-client";
import { pluginCardKinds, pluginClientTools, runPluginTools } from "@supersolutions/super-chat-plugin/headless";
import { createMemoryThreadStore, type Provider, type StreamEvent } from "@supersolutions/super-harness-core";
import { createHarness, createHarnessHandler, type Harness } from "@supersolutions/super-harness-server";

type ChatPlugin = Parameters<typeof runPluginTools>[0];
type PluginTool = NonNullable<ChatPlugin["tools"]>[number];

type Turn = { text?: string; call?: { callId: string; name: string; input: unknown } };

function script(turns: Turn[], seen: unknown[]): Provider {
  let asked = 0;
  return {
    id: "script",
    label: "script",
    capabilities: { streaming: true, backgroundJobs: false, resumableStreams: false, tools: true, parallelToolCalls: true, images: false, files: false, audio: false, reasoning: false, strictJsonSchema: false, serverSideHistory: false, fileUpload: false },
    transport: { kind: "custom", credentialSafe: true, fetch: async () => { throw new Error("no network"); } } as never,
    generate: async () => { throw new Error("sync not used"); },
    async *stream(request): AsyncGenerator<StreamEvent> {
      seen.push(request.messages);
      const turn = turns[asked++] ?? { text: "Done." };
      yield { type: "start", modelId: "script-1" };
      if (turn.text) yield { type: "text-delta", delta: turn.text };
      if (turn.call) {
        yield { type: "tool-call-start", callId: turn.call.callId, name: turn.call.name };
        yield { type: "tool-call-end", ...turn.call };
      }
      yield { type: "finish", finishReason: turn.call ? "tool-calls" : "stop", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } };
    },
  };
}

const ran: { name: string; input: unknown; confirmed?: boolean }[] = [];
const tool = (name: string, authority: "read" | "draft" | "act", extra: Partial<PluginTool> = {}): PluginTool => ({
  name,
  description: name,
  authority,
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  run: async (input, ctx) => {
    ran.push({ name, input, ...(ctx?.confirmed ? { confirmed: true } : {}) });
    return { marked: (input as { text: string }).text };
  },
  ...extra,
});

const plugin: ChatPlugin = {
  manifest: {
    manifestVersion: 0,
    name: "notes",
    version: "0.0.1",
    license: "Apache-2.0",
    capabilities: [
      { id: "notes.page", surface: "card" as const, cardKind: "notes.page" },
      ...["mark", "erase"].map((name) => ({ id: `notes.${name}`, surface: "tool" as const, toolName: name })),
    ],
  },
  cardKinds: [{ kind: "notes.page", summary: "A page: {title}.", schema: { type: "object", properties: { title: { type: "string" } } }, validate: () => ({ ok: true }) }],
  tools: [tool("mark", "draft"), tool("erase", "act", { confirm: true })],
};

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  ran.length = 0;
  for (const clean of cleanups.splice(0)) await clean();
});

async function app(turns: Turn[]) {
  const stateDir = await mkdtemp(join(tmpdir(), "client-tools-"));
  const seen: unknown[] = [];
  const provider = script(turns, seen);
  const harness: Harness = createHarness({
    stateDir,
    agents: [{ id: "writer", model: "script-1", instructions: "Help.", tools: ["cards"], cardKinds: pluginCardKinds(plugin), customTools: pluginClientTools(plugin) }],
    provider: () => provider,
  });
  cleanups.push(async () => {
    await harness.close();
    await rm(stateDir, { recursive: true, force: true });
  });
  const handler = createHarnessHandler(harness, { authorize: () => ({ owner: "ann" }) });
  const serve: typeof fetch = async (input, init) => handler(new Request(input as string, init));
  const client = new AgentClient(
    serverRunConfig({
      runner: createRunRunner({ url: "http://app.test/api/agents/writer/runs", fetch: serve, clientTools: runPluginTools(plugin) }),
      threadStore: createMemoryThreadStore(),
    }),
  );
  return { client, model: () => JSON.stringify(seen.at(-1)) };
}

describe("a plugin's tools with the agent on a server", () => {
  it("declares each tool as the screen's, asking first where the plugin says so", () => {
    expect(pluginClientTools(plugin).map(({ name, client, permission, effect }) => ({ name, client, permission, effect }))).toEqual([
      { name: "mark", client: true, permission: "allow", effect: "reversible" },
      { name: "erase", client: true, permission: "ask", effect: "irreversible" },
    ]);
  });

  it("runs the tool here and gives the server its result, showing no card", async () => {
    const { client, model } = await app([{ call: { callId: "c1", name: "mark", input: { text: "fee" } } }, { text: "Marked." }]);
    const cards: string[] = [];
    client.store.subscribe(() => {
      const card = client.pendingCard();
      if (card) cards.push(card.spec.kind);
    });

    await client.send("mark the fee");

    expect(ran).toEqual([{ name: "mark", input: { text: "fee" } }]);
    expect(cards).toEqual([]);
    expect(client.store.get().status).toBe("done");
    expect(model()).toContain("marked");
  });

  it("shows the plugin's own card from the server", async () => {
    const { client } = await app([{ call: { callId: "c1", name: "visualize", input: { kind: "notes.page", spec: { title: "Fees" } } } }, { text: "Here." }]);

    await client.send("show the page");

    expect(client.store.get().cards.map((c) => c.spec)).toEqual([{ kind: "notes.page", title: "Fees" }]);
  });

  it("asks the person first for a tool marked confirm, then runs it", async () => {
    const { client } = await app([{ call: { callId: "c1", name: "erase", input: { text: "all" } } }, { text: "Erased." }]);
    const answered = new Set<string>();
    client.store.subscribe(() => {
      const card = client.pendingCard();
      if (card?.spec.kind !== "confirm" || answered.has(card.id)) return;
      answered.add(card.id);
      expect(ran).toEqual([]);
      queueMicrotask(() => client.respond({ cardId: card.id, callId: card.callId, kind: "confirm", type: "confirm", at: Date.now() }));
    });

    await client.send("erase it");

    expect(answered.size).toBe(1);
    expect(ran).toEqual([{ name: "erase", input: { text: "all" }, confirmed: true }]);
    expect(client.store.get().status).toBe("done");
  });

  it("does not run a confirm tool whose call was never approved, and leaves a changing tool alone after a reload", async () => {
    const run = runPluginTools(plugin);
    const call = { callId: "c1", name: "erase", input: { text: "x" }, approved: false, resumed: false };
    await expect(run(call)).resolves.toMatchObject({ error: expect.stringContaining('permission "ask"') });
    expect(run({ ...call, approved: true, resumed: true })).toBeUndefined();
    expect(run({ ...call, name: "unknown" })).toBeUndefined();
    await expect(run({ ...call, name: "mark", input: {} })).resolves.toMatchObject({ error: expect.stringContaining("do not fit") });
    expect(ran).toEqual([]);
  });
});
