// The MCP server, driven by the repo's own MCP client: export, import, and the gate on both sides.

import { describe, expect, it, vi } from "vitest";
import {
  McpClient,
  ToolRegistry,
  createHttpTransport,
  defineAction,
  importMcpTools,
  registerActions,
  type CardSpec,
  type McpElicitHandler,
} from "@supersolutions/super-chat-core";
import { createMcpServer, elicitationFor, type McpServerConfig } from "./mcp-server.js";

const executed = vi.fn();

const simulate = defineAction<{ amount: number }>({
  name: "simulateSupply",
  description: "Dry-run a supply against the policy. Changes nothing.",
  input: { type: "object", required: ["amount"], properties: { amount: { type: "number", minimum: 1 } }, additionalProperties: false },
  side: "read",
  presets: ["observer"],
  run: (input) => ({ passes: input.amount <= 1000, amount: input.amount }),
});
const buildTx = defineAction<{ amount: number }>({
  name: "buildTx",
  description: "Build the supply transaction.",
  input: simulate.input,
  side: "confirm",
  presets: ["executor"],
  approval: (input) => ({ title: "Build this transaction?", summary: [{ label: "Amount", value: `${input.amount} USDC` }], confirmLabel: "Build" }),
  run: (input) => {
    executed(input);
    return { output: { digest: `tx_${input.amount}` }, card: { kind: "stats", title: "Built", items: [{ label: "Amount", value: input.amount }] } };
  },
});
const hidden = defineAction({ name: "hidden", description: "Skill-gated.", input: { type: "object" }, run: () => 1 });
const echo = defineAction({ name: "echo", description: "Echo text.", input: { type: "object", properties: { text: { type: "string" } } }, side: "read", presets: ["observer"], run: (i) => (i as { text?: string }).text ?? "" });

function connect(config: Partial<McpServerConfig> = {}, onElicit?: McpElicitHandler) {
  const server = createMcpServer({ name: "wallet", actions: [simulate, buildTx, hidden, echo], presets: ["observer", "executor"], authorize: () => true, ...config });
  const handle = vi.fn((req: Request) => server.handle(req));
  const transport = createHttpTransport({
    baseUrl: "http://wallet.local/mcp",
    fetchImpl: (async (url: string, init: RequestInit) => handle(new Request(url, init))) as typeof fetch,
  });
  const client = new McpClient({ transport, ...(onElicit ? { onElicit } : {}) });
  return { server, client, handle };
}

describe("createMcpServer over Streamable HTTP", () => {
  it("initializes a session and lists exactly the tools the presets grant", async () => {
    const { client } = connect();
    const { serverInfo, protocolVersion } = await client.connect();
    expect(serverInfo).toEqual({ name: "wallet", version: "1.0.0" });
    expect(protocolVersion).toBe("2025-06-18");
    const tools = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["buildTx", "echo", "simulateSupply"]);
    expect(tools.find((t) => t.name === "simulateSupply")?.inputSchema).toEqual(simulate.input);
  });

  it("runs a read tool and returns structured content with a short text", async () => {
    const { client } = connect();
    const result = await client.callTool("simulateSupply", { amount: 500 });
    expect(result).toEqual({ structuredContent: { passes: true, amount: 500 }, content: [{ type: "text", text: '{"passes":true,"amount":500}' }] });
    expect(await client.callTool("echo", { text: "hi" })).toEqual({ content: [{ type: "text", text: "hi" }] });
  });

  it("refuses what is not granted as an unknown tool, and bad input as a tool error", async () => {
    const { client } = connect({ presets: ["observer"] });
    expect((await client.listTools()).map((t) => t.name).sort()).toEqual(["echo", "simulateSupply"]);
    const notGranted = await client.callTool("buildTx", { amount: 5 });
    expect(notGranted).toMatchObject({ isError: true, content: [{ type: "text", text: "Unknown tool: buildTx" }] });
    expect(await client.callTool("hidden", {})).toMatchObject({ isError: true });
    const bad = await client.callTool("simulateSupply", { amount: 0 });
    expect(bad).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/at least 1/) }] });
  });

  it("asks the person through elicitation before a confirm tool runs, and runs it on a yes", async () => {
    executed.mockClear();
    const asked: unknown[] = [];
    const { client } = connect({}, async (params) => {
      asked.push(params);
      return { action: "accept", content: { confirm: true } };
    });
    const result = await client.callTool("buildTx", { amount: 250 });
    expect(asked).toEqual([
      {
        message: "Build the supply transaction.\n- Amount: 250 USDC\nBuild this transaction?",
        requestedSchema: {
          type: "object",
          properties: { confirm: { type: "boolean", title: "Build", description: "Build this transaction?", default: true } },
          required: ["confirm"],
        },
      },
    ]);
    expect(result.structuredContent).toEqual({ digest: "tx_250" });
    expect(result.content.at(-1)).toEqual({ type: "text", text: "Shown in the app as a stats card: Built." });
    expect(executed).toHaveBeenCalledOnce();
  });

  it("runs nothing on a decline, an unticked confirm, or a client that cannot ask", async () => {
    executed.mockClear();
    const declined = connect({}, async () => ({ action: "decline" }));
    expect(await declined.client.callTool("buildTx", { amount: 1 })).toMatchObject({ isError: true, content: [{ text: "The user declined." }] });
    const unticked = connect({}, async () => ({ action: "accept", content: { confirm: false } }));
    expect(await unticked.client.callTool("buildTx", { amount: 1 })).toMatchObject({ isError: true });
    const mute = connect();
    expect(await mute.client.callTool("buildTx", { amount: 1 })).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/cannot ask/) }] });
    expect(executed).not.toHaveBeenCalled();
  });

  it("takes authorize's confirmation instead of asking, and its refusal", async () => {
    executed.mockClear();
    const onElicit = vi.fn<McpElicitHandler>(async () => ({ action: "decline" }));
    const confirmed = connect({ authorize: (_req, call) => (call.name === "buildTx" ? { confirmed: true } : true) }, onElicit);
    expect((await confirmed.client.callTool("buildTx", { amount: 3 })).structuredContent).toEqual({ digest: "tx_3" });
    expect(onElicit).not.toHaveBeenCalled();
    const refused = connect({ authorize: () => false });
    expect(await refused.client.callTool("simulateSupply", { amount: 3 })).toMatchObject({ isError: true, content: [{ text: 'Not authorized to run "simulateSupply".' }] });
  });

  it("guards the endpoint: authenticate, origin, unknown session, methods", async () => {
    const { server } = connect({ authenticate: (req) => req.headers.get("authorization") === "Bearer t" });
    const init = (headers: Record<string, string> = {}) =>
      new Request("http://wallet.local/mcp", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
    expect((await server.handle(init())).status).toBe(401);
    expect((await server.handle(init({ authorization: "Bearer t" }))).status).toBe(200);
    expect((await server.handle(init({ authorization: "Bearer t", origin: "http://evil.example" }))).status).toBe(403);
    expect((await server.handle(init({ authorization: "Bearer t", "mcp-session-id": "nope" }))).status).toBe(404);
    expect((await server.handle(new Request("http://wallet.local/mcp", { headers: { authorization: "Bearer t" } }))).status).toBe(405);
  });
});

describe("export, then import", () => {
  it("round-trips the tool set, the schemas, the preset gate and the confirmation", async () => {
    executed.mockClear();
    const source = registerActions(new ToolRegistry(), [simulate, buildTx, hidden, echo]);
    for (const presets of [["observer"], ["observer", "executor"]]) {
      const { client } = connect({ actions: undefined, registry: source, presets }, async () => ({ action: "decline" }));
      const imported = await importMcpTools(client, { namespace: "wallet" });
      const local = source.resolve({ presets }).map((t) => ({ name: `wallet_${t.name}`, inputSchema: t.inputSchema }));
      expect(imported.map((t) => ({ name: t.name, inputSchema: t.inputSchema }))).toEqual(local);
    }

    // The confirm tool, imported, asks through the importing host's own card.
    const { client } = connect({}, async () => ({ action: "decline" }));
    const tools = await importMcpTools(client, { namespace: "wallet" });
    const build = tools.find((t) => t.name === "wallet_buildTx")!;
    const cards: CardSpec[] = [];
    const ctx = (answer: unknown) => ({
      vars: {},
      callId: "c1",
      requestCard: async (spec: CardSpec) => {
        cards.push(spec);
        return answer;
      },
    });
    expect(await build.execute!({ amount: 9 }, ctx({ cancelled: true }))).toMatchObject({ failure: "execution-error" });
    expect(executed).not.toHaveBeenCalled();
    expect(await build.execute!({ amount: 9 }, ctx({ confirm: true }))).toEqual({ output: { digest: "tx_9" } });
    expect(executed).toHaveBeenCalledOnce();
    expect(cards[0]).toMatchObject({ kind: "form", fields: [{ name: "confirm", label: "Build", type: "boolean" }] });
  });
});

describe("createMcpServer's authorize requirement", () => {
  it("throws without authorize when a non-read tool is exposed, and allows read-only exposure", async () => {
    expect(() => createMcpServer({ actions: [simulate, buildTx], presets: ["observer", "executor"] })).toThrow(/createMcpServer needs `authorize`.*"buildTx" \(confirm\)/);
    const readOnly = createMcpServer({ name: "wallet", actions: [simulate, buildTx], presets: ["observer"] });
    const transport = createHttpTransport({
      baseUrl: "http://wallet.local/mcp",
      fetchImpl: (async (url: string, init: RequestInit) => readOnly.handle(new Request(url, init))) as typeof fetch,
    });
    const client = new McpClient({ transport });
    await client.connect();
    expect((await client.listTools()).map((t) => t.name)).toEqual(["simulateSupply"]);
  });

  it("refuses a non-read tool a registry gained later when there is no authorize", async () => {
    const registry = new ToolRegistry();
    const server = createMcpServer({ registry, presets: ["executor"] });
    const run = vi.fn(() => "done");
    registry.register({ name: "late", description: "Added later.", inputSchema: { type: "object" }, side: "write", execute: run }, ["executor"]);
    const transport = createHttpTransport({
      baseUrl: "http://wallet.local/mcp",
      fetchImpl: (async (url: string, init: RequestInit) => server.handle(new Request(url, init))) as typeof fetch,
    });
    const client = new McpClient({ transport });
    await client.connect();
    const result = (await client.callTool("late", {})) as { isError?: boolean };
    expect(result.isError).toBe(true);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("createMcpServer over stdio", () => {
  it("serves newline-delimited JSON-RPC, elicitation included", async () => {
    const server = createMcpServer({ actions: [simulate, buildTx], presets: ["observer", "executor"], authorize: () => true });
    const lines: string[] = [];
    let push!: (line: string | null) => void;
    const queue: (string | null)[] = [];
    const waiters: ((v: string | null) => void)[] = [];
    push = (line) => {
      const w = waiters.shift();
      if (w) w(line);
      else queue.push(line);
    };
    const input: AsyncIterable<string> = {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          const next = queue.length ? queue.shift()! : await new Promise<string | null>((r) => waiters.push(r));
          if (next === null) return;
          yield next;
        }
      },
    };
    const replies: Record<string, unknown>[] = [];
    const nextReply = () => vi.waitFor(() => {
      const r = replies.shift();
      if (!r) throw new Error("no reply yet");
      return r;
    });
    const done = server.serveStdio({
      input,
      output: {
        write: (chunk: string) => {
          lines.push(chunk);
          replies.push(JSON.parse(chunk));
        },
      },
    });
    const send = (m: unknown) => push(`${JSON.stringify(m)}\n`);

    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: { elicitation: {} } } });
    expect(await nextReply()).toMatchObject({ id: 1, result: { protocolVersion: "2025-03-26", serverInfo: { name: "superchat-actions" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(((await nextReply()).result as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(["buildTx", "simulateSupply"]);

    executed.mockClear();
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "buildTx", arguments: { amount: 4 } } });
    const ask = await nextReply();
    expect(ask).toMatchObject({ method: "elicitation/create", id: expect.any(String) });
    send({ jsonrpc: "2.0", id: ask.id, result: { action: "accept", content: { confirm: true } } });
    expect(await nextReply()).toMatchObject({ id: 3, result: { structuredContent: { digest: "tx_4" } } });
    expect(executed).toHaveBeenCalledOnce();

    send({ jsonrpc: "2.0", id: 4, method: "nope" });
    expect(await nextReply()).toMatchObject({ id: 4, error: { code: -32601 } });
    push("not json\n");
    expect(await nextReply()).toMatchObject({ error: { code: -32700 } });
    push(null);
    await done;
    expect(lines.every((l) => l.endsWith("\n"))).toBe(true);
  });
});

describe("elicitationFor", () => {
  it("maps a form card to a requested schema and refuses kinds it cannot show", () => {
    expect(
      elicitationFor({
        kind: "form",
        title: "Pick",
        fields: [
          { name: "venue", label: "Venue", type: "select", options: [{ value: "a", label: "A" }], required: true },
          { name: "size", label: "Size", type: "number", min: 1 },
          { name: "note", label: "Note", type: "text", placeholder: "Optional" },
        ],
      }),
    ).toEqual({
      message: "Pick",
      requestedSchema: {
        type: "object",
        properties: {
          venue: { type: "string", title: "Venue", enum: ["a"], enumNames: ["A"] },
          size: { type: "number", title: "Size", minimum: 1 },
          note: { type: "string", title: "Note", description: "Optional" },
        },
        required: ["venue"],
      },
    });
    expect(elicitationFor({ kind: "markdown", text: "x" } as CardSpec)).toBeUndefined();
  });
});
