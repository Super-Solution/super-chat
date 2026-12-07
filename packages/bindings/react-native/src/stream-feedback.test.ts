import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUPERCHAT_MOBILE_AGENT_LOADING } from "@supersolutions/super-chat-ui/mobile-agent";
import { schedulePendingPlaceholder, scheduleQuietCursor } from "./stream-feedback.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("native stream feedback", () => {
  it("shows work still pending at 200 ms and skips work already finished", () => {
    const slow = vi.fn();
    const quick = vi.fn();
    schedulePendingPlaceholder(slow, SUPERCHAT_MOBILE_AGENT_LOADING.skeletonDelayMs);
    const finish = schedulePendingPlaceholder(quick, SUPERCHAT_MOBILE_AGENT_LOADING.skeletonDelayMs);
    vi.advanceTimersByTime(199);
    expect(slow).not.toHaveBeenCalled();
    finish();
    vi.advanceTimersByTime(1);
    expect(slow).toHaveBeenCalledTimes(1);
    expect(quick).not.toHaveBeenCalled();
  });

  it("waits 420 ms from the latest text delta and keeps the cursor solid with Reduce Motion", () => {
    const blink = vi.fn();
    const cancelPrevious = scheduleQuietCursor(Date.now(), false, blink);
    vi.advanceTimersByTime(300);
    const latestTextAt = Date.now();
    cancelPrevious();
    vi.advanceTimersByTime(20);
    scheduleQuietCursor(latestTextAt, false, blink);
    scheduleQuietCursor(latestTextAt, true, blink);
    vi.advanceTimersByTime(399);
    expect(blink).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(blink).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(blink).toHaveBeenCalledTimes(1);
  });
});
