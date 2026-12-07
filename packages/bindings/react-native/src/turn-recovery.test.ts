import { expect, it, vi } from "vitest";
import { subscribeToRecovery } from "./turn-recovery.js";

function scopedClient() {
  let signal: () => void = () => { throw new Error("No availability listener registered"); };
  const unsubscribe = vi.fn();
  const config: { runner?: () => void } = { runner: () => undefined };
  const state: { id: string; run: { finishReason?: string } } = { id: "one", run: {} };
  const client = {
    isRunning: false,
    getConfig: () => config,
    store: { get: () => state },
    resume: vi.fn(async () => undefined),
  };
  const subscribe = (onAvailable: () => void) => { signal = onAvailable; return unsubscribe; };
  return { client, state, config, subscribe, unsubscribe, available: () => signal() };
}

it("checks availability only on signal and coalesces signals until the resume finishes", async () => {
  const host = scopedClient();
  let confirm: (value: boolean) => void = () => { throw new Error("No resume probe started"); };
  const shouldResume = vi.fn(() => new Promise<boolean>((resolve) => { confirm = resolve; }));
  const stop = subscribeToRecovery(host.client, { subscribe: host.subscribe, shouldResume });
  expect(shouldResume).not.toHaveBeenCalled();
  host.available();
  host.available();
  expect(shouldResume).toHaveBeenCalledTimes(1);
  confirm(true);
  await vi.waitFor(() => expect(host.client.resume).toHaveBeenCalledTimes(1));
  stop();
  expect(host.unsubscribe).toHaveBeenCalledTimes(1);
});

it("does not resume open, cancelled, unconfirmed or abandoned threads", async () => {
  const host = scopedClient();
  const shouldResume = vi.fn(async (_threadId: string, _signal: AbortSignal) => true);
  const stop = subscribeToRecovery(host.client, { subscribe: host.subscribe, shouldResume });
  host.client.isRunning = true;
  host.available();
  host.client.isRunning = false;
  host.state.run.finishReason = "cancelled";
  host.available();
  expect(shouldResume).not.toHaveBeenCalled();
  delete host.state.run.finishReason;
  host.available();
  host.state.id = "two";
  await Promise.resolve();
  shouldResume.mockResolvedValueOnce(false);
  host.available();
  await Promise.resolve();
  host.available();
  stop();
  await Promise.resolve();
  expect(shouldResume).toHaveBeenCalledTimes(3);
  expect(shouldResume.mock.calls[2]?.[1].aborted).toBe(true);
  expect(host.client.resume).not.toHaveBeenCalled();
});
