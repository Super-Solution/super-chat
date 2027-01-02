// How a turn ends when its runner does not say. A server-run turn reads a network stream, so a dropped or closed
// connection is the ordinary failure, and the thread must come out of it able to take the next message.

import { describe, expect, it } from "vitest";
import type { RunEvent } from "@supersolutions/super-harness-core";
import { AgentClient, type TurnRunner } from "./client.js";
import { serverRunConfig } from "./server-run.js";

const start: RunEvent = { type: "run-start", runId: "srv_1", mode: "stream" };
const finish: RunEvent = { type: "run-finish", runId: "srv_1", finishReason: "stop", usage: { totalTokens: 1 }, steps: 1 };
const flush = () => new Promise((r) => setTimeout(r, 0));

const answered: TurnRunner = async function* () {
  yield start;
  yield { type: "text-delta", delta: "ok" };
  yield finish;
};

describe("a turn whose runner does not finish it", () => {
  it("a throw after some text is an error, keeps the text, and the next message can be sent", async () => {
    let calls = 0;
    const runner: TurnRunner = async function* (...args) {
      if (++calls > 1) return yield* answered(...args);
      yield start;
      yield { type: "text-delta", delta: "partial" };
      throw new Error("network down");
    };
    const client = new AgentClient(serverRunConfig({ runner }));
    await client.send("hi");

    const s = client.store.get();
    expect(s.status).toBe("error");
    expect((s.error as Error).message).toBe("network down");
    expect(s.messages.at(-1)?.parts).toMatchObject([{ type: "text", text: "partial" }]);

    await client.send("again");
    expect(client.store.get().status).toBe("done");
    expect(client.store.get().error).toBeUndefined();
  });

  it("a stream that closes without run-finish is an error, not a thread that reads running for good", async () => {
    const runner: TurnRunner = async function* () {
      yield start;
      yield { type: "text-delta", delta: "cut off" };
    };
    const client = new AgentClient(serverRunConfig({ runner }));
    await client.send("hi");

    const s = client.store.get();
    expect(s.status).toBe("error");
    expect((s.error as Error).message).toMatch(/ended before it finished/);
    expect(client.isRunning).toBe(false);
    await expect(client.send("again")).resolves.toBeUndefined();
  });

  it("a runner that yields nothing leaves the thread as it was", async () => {
    const client = new AgentClient(serverRunConfig({ runner: async function* () {} }));
    await client.resume();
    expect(client.store.get().status).toBe("idle");
    expect(client.store.get().error).toBeUndefined();
  });

  it("preserves an interrupted reply when a resume yields nothing or follows a different run", async () => {
    let newRun = false;
    const runner: TurnRunner = async function* (_messages, _config, turn) {
      if (turn.kind === "send") {
        yield start;
        yield { type: "text-delta", delta: "Interrupted reply" };
        throw new Error("network down");
      }
      if (!newRun) return;
      yield { type: "run-snapshot", parts: [{ type: "text", text: "Different reply" }], cards: [] };
      yield { ...finish, runId: "srv_2" };
    };
    const client = new AgentClient(serverRunConfig({ runner }));
    await client.send("hi");
    const interrupted = client.store.get();

    await client.resume();
    expect(client.store.get()).toMatchObject({ status: "error", error: interrupted.error, messages: interrupted.messages });

    newRun = true;
    await client.resume();
    expect(client.store.get().messages.map(message => message.parts)).toEqual([
      [{ type: "text", text: "hi" }],
      [{ type: "text", text: "Interrupted reply" }],
      [{ type: "text", text: "Different reply" }],
    ]);
  });

  it("the person's stop is a finished turn even when the runner reports the abort as a throw", async () => {
    const runner: TurnRunner = async function* (_m, config) {
      yield start;
      yield { type: "text-delta", delta: "so far" };
      await new Promise<void>((_, reject) => {
        config.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    };
    const client = new AgentClient(serverRunConfig({ runner }));
    const sending = client.send("hi");
    await flush();
    client.stop();
    await sending;

    const s = client.store.get();
    expect(s.status).toBe("done");
    expect(s.error).toBeUndefined();
    expect(s.stopping).toBe(false);
    expect(s.messages.at(-1)?.parts).toMatchObject([{ type: "text", text: "so far" }]);
  });

  it("a stopped turn that produced nothing does not leave the thread 'stopping'", async () => {
    const runner: TurnRunner = async function* (_m, config) {
      yield start;
      await new Promise<void>((resolve) => config.signal?.addEventListener("abort", () => resolve()));
    };
    const client = new AgentClient(serverRunConfig({ runner }));
    const sending = client.send("hi");
    await flush();
    client.stop();
    await sending;
    expect(client.store.get()).toMatchObject({ status: "done", stopping: false });
  });

  it("a frame that is not an event is skipped", async () => {
    const runner: TurnRunner = async function* () {
      yield start;
      yield null as never;
      yield undefined as never;
      yield "text" as never;
      yield { type: "text-delta", delta: "fine" };
      yield finish;
    };
    const client = new AgentClient(serverRunConfig({ runner }));
    await client.send("hi");
    expect(client.store.get().status).toBe("done");
    expect(client.store.get().messages.at(-1)?.parts).toMatchObject([{ type: "text", text: "fine" }]);
  });

  it("starting a new thread mid-run does not carry 'stopping' into it", async () => {
    const runner: TurnRunner = async function* (_m, config) {
      yield start;
      await new Promise<void>((resolve) => config.signal?.addEventListener("abort", () => resolve()));
    };
    const client = new AgentClient(serverRunConfig({ runner }));
    const sending = client.send("hi");
    await flush();
    client.newThread();
    await sending;
    expect(client.store.get()).toMatchObject({ status: "idle", stopping: false, messages: [] });
  });
});
