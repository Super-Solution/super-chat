import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startVisiblePoll, type PageWatch } from "./visible-poll.js";

function fakePage() {
  let visible = true;
  let back: () => void = () => {};
  const page: PageWatch = { isVisible: () => visible, onReturn: (f) => ((back = f), () => (back = () => {})) };
  return { page, show: (v: boolean) => ((visible = v), back()) };
}

describe("startVisiblePoll", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs on return and on the interval, not while hidden, and stops", async () => {
    const run = vi.fn();
    const { page, show } = fakePage();
    const stop = startVisiblePoll({ run, everyMs: 1000, minGapMs: 100, page });
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(1);
    show(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);
    show(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    stop();
    show(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not overlap or repeat within the gap, and goes on after a failure", async () => {
    let finish: () => void = () => {};
    const run = vi.fn(() => new Promise<void>((_, reject) => (finish = () => reject(new Error("down")))));
    const onError = vi.fn();
    const { page, show } = fakePage();
    startVisiblePoll({ run, minGapMs: 100, page, onError });
    show(true);
    await vi.advanceTimersByTimeAsync(500);
    show(true);
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledTimes(1);
    show(true);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does nothing where there is no page", () => {
    expect(() => startVisiblePoll({ run: () => {} })()).not.toThrow();
  });
});
