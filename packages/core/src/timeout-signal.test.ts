import { afterEach, describe, expect, it, vi } from "vitest";
import { timeoutSignal } from "./timeout-signal.js";

describe("timeoutSignal", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("times out with a TimeoutError where the platform has no AbortSignal.timeout", () => {
    vi.useFakeTimers();
    const native = AbortSignal.timeout;
    (AbortSignal as { timeout?: unknown }).timeout = undefined;
    try {
      const signal = timeoutSignal(50);
      expect(signal.aborted).toBe(false);
      vi.advanceTimersByTime(50);
      expect((signal.reason as Error).name).toBe("TimeoutError");
    } finally {
      AbortSignal.timeout = native;
    }
  });
});
