import { expect, it, vi } from "vitest";
import { AgentClient, serverRunConfig, type TurnRunner } from "@supersolutions/super-chat-client";
import { subscribeToRecovery } from "./turn-recovery.js";

function scopedClient() {
  let signal: () => void = () => { throw new Error("No availability listener registered"); };
  const unsubscribe = vi.fn();
  const config: { runner?: () => void } = { runner: () => undefined };
  const state: { id: string; headId: string; status: string; run: { finishReason?: string } } = {
    id: "one", headId: "failed-reply", status: "error", run: {},
  };
  const client = {
    isRunning: false,
    getConfig: () => config,
    store: { get: () => state },
    resume: vi.fn(async () => undefined),
    regenerate: vi.fn(async () => undefined),
  };
  const subscribe = (onAvailable: () => void) => { signal = onAvailable; return unsubscribe; };
  return { client, state, config, subscribe, unsubscribe, available: () => signal() };
}

it("checks availability only on signal and coalesces signals until the resume finishes", async () => {
  const host = scopedClient();
  let confirm: (value: boolean) => void = () => { throw new Error("No resume probe started"); };
  const shouldResume = vi.fn(() => new Promise<boolean>((resolve) => { confirm = resolve; }));
  const session = subscribeToRecovery(host.client, { subscribe: host.subscribe, shouldResume });
  expect(shouldResume).not.toHaveBeenCalled();
  host.available();
  host.available();
  await Promise.resolve();
  expect(shouldResume).toHaveBeenCalledTimes(1);
  confirm(true);
  await vi.waitFor(() => expect(host.client.resume).toHaveBeenCalledTimes(1));
  session.dispose();
  expect(host.unsubscribe).toHaveBeenCalledTimes(1);
});

it("rechecks the new thread even while the old probe is pending", async () => {
  const host = scopedClient();
  let confirmOld!: (value: boolean) => void;
  const shouldResume = vi.fn((threadId: string, _signal: AbortSignal) => threadId === "one"
    ? new Promise<boolean>((resolve) => { confirmOld = resolve; })
    : true);
  const session = subscribeToRecovery(host.client, { subscribe: host.subscribe, shouldResume });
  host.available();
  await Promise.resolve();
  host.state.id = "two";
  host.available();
  await vi.waitFor(() => expect(host.client.resume).toHaveBeenCalledTimes(1));
  expect(shouldResume.mock.calls.map(([id]) => id)).toEqual(["one", "two"]);
  expect(shouldResume.mock.calls[0]?.[1].aborted).toBe(true);
  confirmOld(true);
  await Promise.resolve();
  expect(host.client.resume).toHaveBeenCalledTimes(1);
  session.dispose();
});

it("does not resume open, cancelled, unconfirmed or disposed threads", async () => {
  const host = scopedClient();
  const shouldResume = vi.fn(async (_threadId: string, _signal: AbortSignal) => false);
  const session = subscribeToRecovery(host.client, { subscribe: host.subscribe, shouldResume });
  host.client.isRunning = true;
  host.available();
  host.client.isRunning = false;
  host.state.run.finishReason = "cancelled";
  host.available();
  expect(shouldResume).not.toHaveBeenCalled();
  delete host.state.run.finishReason;
  host.available();
  await vi.waitFor(() => expect(shouldResume).toHaveBeenCalledTimes(1));
  shouldResume.mockResolvedValueOnce(true);
  session.available();
  await Promise.resolve();
  session.dispose();
  await Promise.resolve();
  expect(shouldResume.mock.calls[1]?.[1].aborted).toBe(true);
  expect(host.client.resume).not.toHaveBeenCalled();
});

it.each([true, false])("joins a foreground probe when retrying a failure (live: %s)", async (live) => {
  const host = scopedClient();
  const shouldResume = vi.fn(async () => live);
  const session = subscribeToRecovery(host.client, { shouldResume });
  session.available();
  await session.retry();
  expect(shouldResume).toHaveBeenCalledTimes(1);
  expect(host.client.resume).toHaveBeenCalledTimes(Number(live));
  expect(host.client.regenerate).toHaveBeenCalledTimes(Number(!live));
  session.dispose();
});

it("keeps an unreachable server retryable without issuing a replacement run", async () => {
  const host = scopedClient();
  const failure = new Error("offline");
  const shouldResume = vi.fn(async (): Promise<boolean> => { throw failure; });
  const onError = vi.fn();
  const session = subscribeToRecovery(host.client, { shouldResume, onError });
  await session.retry();
  expect(onError).toHaveBeenCalledWith(failure);
  expect(host.client.resume).not.toHaveBeenCalled();
  expect(host.client.regenerate).not.toHaveBeenCalled();
  shouldResume.mockResolvedValueOnce(false);
  await session.retry();
  expect(host.client.regenerate).toHaveBeenCalledOnce();
  session.dispose();
});

it.each([true, false])("discards a probe after a newer local turn finishes (live: %s)", async (live) => {
  const host = scopedClient();
  let confirm!: (value: boolean) => void;
  const session = subscribeToRecovery(host.client, {
    shouldResume: () => new Promise<boolean>((resolve) => { confirm = resolve; }),
  });
  const retrying = session.retry();
  await Promise.resolve();
  host.state.headId = "new-reply";
  host.state.status = "done";
  confirm(live);
  await retrying;
  expect(host.client.resume).not.toHaveBeenCalled();
  expect(host.client.regenerate).not.toHaveBeenCalled();
  session.dispose();
});

it("follows a live run after the host hydrates its saved history", async () => {
  const host = scopedClient();
  const session = subscribeToRecovery(host.client, {
    shouldResume: () => {
      host.state.headId = "restored-history";
      host.state.status = "idle";
      return true;
    },
  });
  await session.retry();
  expect(host.client.resume).toHaveBeenCalledOnce();
  session.dispose();
});

it.each([true, false])("replays a detached server turn as one reply (repeat run-start: %s)", async (repeatStart) => {
  const requests: string[] = [];
  const runId = "server-run";
  const runner: TurnRunner = async function* (_messages, _config, turn) {
    requests.push(turn.kind);
    if (turn.kind === "send" || repeatStart) yield { type: "run-start", runId, mode: "stream" };
    if (turn.kind === "send") {
      yield { type: "text-delta", delta: "Partial answer" };
      throw new Error("Connection lost");
    }
    yield { type: "run-snapshot", parts: [{ type: "text", text: "Full answer" }], cards: [] };
    yield { type: "text-delta", delta: " received." };
    yield { type: "run-finish", runId, finishReason: "stop", usage: {}, steps: 1 };
  };
  const client = new AgentClient(serverRunConfig({ runner }));
  await client.send("Hello");
  expect(client.store.get().status).toBe("error");
  const partial = client.store.get().messages.at(-1);

  const session = subscribeToRecovery(client, { shouldResume: () => true });
  await session.retry();

  const { messages, status } = client.store.get();
  expect(requests).toEqual(["send", "resume"]);
  expect(status).toBe("done");
  expect(messages.map(message => message.role)).toEqual(["user", "assistant"]);
  expect(messages[1]?.parts).toEqual([{ type: "text", text: "Full answer received." }]);
  expect(messages[1]?.id).toBe(partial?.id);
  session.dispose();
});
