import { describe, expect, it } from "vitest";
import { AgentClient } from "./client.js";
import { createRunRunner } from "./run-runner.js";
import { serverRunConfig } from "./server-run.js";

// The run routes of a server, as far as one turn needs them: what was posted, and a run that says one line.
function server() {
  const posted: Record<string, unknown>[] = [];
  const events = [
    { type: "run-start", runId: "r", mode: "stream" },
    { type: "text-delta", delta: "ok" },
    { type: "run-finish", runId: "r", usage: {}, steps: 1, durationMs: 1, stopReason: "complete" },
  ];
  const fetcher: typeof fetch = async (_input, init) => {
    if (init?.method !== "POST") {
      return new Response(events.map((event, i) => `id: ${i + 1}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
    }
    posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return Response.json({ id: "r" }, { status: 201 });
  };
  return { posted, client: new AgentClient(serverRunConfig({ runner: createRunRunner({ fetch: fetcher }) })) };
}

describe("createRunRunner", () => {
  it("says which of the person's messages a retry or an edit replaces", async () => {
    const { posted, client } = server();
    await client.send("first");
    await client.send("second");
    await client.regenerate();
    const first = client.store.get().messages.find((m) => m.role === "user")!;
    await client.editMessage(first.id, "changed");
    await client.send("after");
    expect(posted.map((body) => [body.kind, body.userTurn])).toEqual([
      ["send", undefined],
      ["send", undefined],
      ["regenerate", 1],
      ["edit", 0],
      ["send", undefined],
    ]);
  });
});
