// SupWallet's actions over MCP and HTTP: the playground routes, driven by the repo's own MCP client.

import { describe, expect, it } from "vitest";
import { McpClient, createHttpTransport, type McpElicitRequest } from "@supersolutions/super-harness-core";
import * as mcpRoute from "../../app/api/supwallet/mcp/route";
import * as actionsRoute from "../../app/api/supwallet/actions/[[...name]]/route";

const routeFetch = (async (url: string, init: RequestInit) => {
  const request = new Request(url, init);
  const method = request.method as "POST" | "GET" | "DELETE";
  return mcpRoute[method](request);
}) as typeof fetch;

function client(onElicit?: (params: McpElicitRequest) => Promise<{ action: "accept"; content: Record<string, unknown> } | { action: "decline" }>) {
  return new McpClient({
    transport: createHttpTransport({ baseUrl: "http://localhost:3210/api/supwallet/mcp", fetchImpl: routeFetch }),
    clientInfo: { name: "test", version: "1" },
    ...(onElicit ? { onElicit } : {}),
  });
}

describe("SupWallet over MCP", () => {
  it("lists the three actions and runs the simulation directly", async () => {
    const c = client();
    expect((await c.connect()).serverInfo.name).toBe("supwallet");
    expect((await c.listTools()).map((t) => t.name).sort()).toEqual(["executeAgentAction", "getPositions", "simulateAgentAction"]);
    const sim = await c.callTool("simulateAgentAction", { action: "scallop" });
    expect(sim.structuredContent).toMatchObject({ action: "scallop", passes: true, policyAfter: "Supplied" });
  }, 15_000);

  it("asks before executing, and settles only on a yes", async () => {
    const asked: McpElicitRequest[] = [];
    const yes = client(async (params) => {
      asked.push(params);
      return { action: "accept", content: { confirm: true } };
    });
    const done = await yes.callTool("executeAgentAction", { action: "scallop" });
    expect(asked[0]?.message).toMatch(/Lend USDC on Scallop\?/);
    expect(done.structuredContent).toMatchObject({ action: "scallop", status: "settled" });
    expect(done.content.at(-1)).toMatchObject({ text: expect.stringMatching(/supwallet-action card: Lend USDC on Scallop/) });

    const no = client(async () => ({ action: "decline" }));
    expect(await no.callTool("executeAgentAction", { action: "scallop" })).toMatchObject({ isError: true });
    const mute = client();
    expect(await mute.callTool("executeAgentAction", { action: "scallop" })).toMatchObject({ isError: true });
  }, 15_000);
});

describe("SupWallet over HTTP", () => {
  const post = (name: string, body: unknown, headers: Record<string, string> = {}) =>
    actionsRoute.POST(new Request(`http://localhost:3210/api/supwallet/actions/${name}`, { method: "POST", headers, body: JSON.stringify(body) }));

  it("runs reads, and holds the execution at 409 until it is confirmed", async () => {
    const listed = (await (await actionsRoute.GET(new Request("http://localhost:3210/api/supwallet/actions"))).json()) as { actions: { name: string }[] };
    expect(listed.actions.map((a) => a.name)).toEqual(["executeAgentAction", "getPositions", "simulateAgentAction"]);
    expect((await post("simulateAgentAction", { action: "compose" })).status).toBe(200);
    expect((await post("simulateAgentAction", { action: "nope" })).status).toBe(400);
    const held = await post("executeAgentAction", { action: "compose" });
    expect(held.status).toBe(409);
    expect(await held.json()).toMatchObject({ error: "needs_confirmation", approval: { title: "Rebalance volatile exposure?" } });
    const ran = await post("executeAgentAction", { action: "compose" }, { "x-supwallet-confirmed": "yes" });
    expect(await ran.json()).toMatchObject({ ok: true, output: { status: "settled" }, card: { kind: "supwallet-action", status: "settled" } });
  }, 15_000);
});

describe("SupWallet's dev-only authorize", () => {
  it("refuses a request that did not reach a loopback host, reads included", async () => {
    const away = await actionsRoute.POST(
      new Request("https://wallet.example.com/api/supwallet/actions/simulateAgentAction", { method: "POST", body: JSON.stringify({ action: "compose" }) }),
    );
    expect(away.status).toBe(403);
    const confirmed = await actionsRoute.POST(
      new Request("https://wallet.example.com/api/supwallet/actions/executeAgentAction", {
        method: "POST",
        headers: { "x-supwallet-confirmed": "yes" },
        body: JSON.stringify({ action: "compose" }),
      }),
    );
    expect(confirmed.status).toBe(403);
  });
});
