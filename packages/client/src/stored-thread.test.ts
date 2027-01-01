// A thread read back from storage is outside data. Opening one must cost at most the entries that are broken.

import { describe, expect, it } from "vitest";
import { createLocalThreadStore } from "@supersolutions/super-harness-core";
import { AgentClient } from "./client.js";
import { serverRunConfig } from "./server-run.js";

describe("openThread on a stored thread with malformed messages", () => {
  it("opens the readable part instead of throwing", async () => {
    const data = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    data.set(
      "s:t",
      JSON.stringify({
        version: 2,
        meta: { id: "t", createdAt: 1, updatedAt: 1, messageCount: 4 },
        messages: [null, { id: "x", role: "user" }, { id: "a", role: "user", parts: [null, { type: "text", text: "hello" }] }, { id: "b", role: "assistant", parentId: "a", parts: [{ type: "text", text: "hi" }] }],
        headId: "b",
      }),
    );
    const client = new AgentClient(serverRunConfig({ runner: async function* () {}, threadStore: createLocalThreadStore("s") }));

    await expect(client.openThread("t")).resolves.toBe(true);
    const s = client.store.get();
    expect(s.messages.map((m) => m.id)).toEqual(["a", "b"]);
    expect(s.messages[0]?.parts).toEqual([{ type: "text", text: "hello" }]);
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });
});
