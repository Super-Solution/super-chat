import { describe, expect, it } from "vitest";
import { AgentError } from "../errors.js";
import { parseRetryAfter, withRetry } from "./retry.js";

const slow = { maxAttempts: 3, baseDelayMs: 5_000, maxDelayMs: 5_000 };

describe("withRetry and a cancelled request", () => {
  it("does not wait out a backoff, or try again, once the signal is aborted", async () => {
    const ac = new AbortController();
    let calls = 0;
    const t0 = Date.now();
    // A stream cut by the abort fails as a retryable network error.
    const run = async () => {
      calls += 1;
      ac.abort();
      throw new AgentError("network", "cut");
    };
    await expect(withRetry(run, { signal: ac.signal, policy: slow })).rejects.toMatchObject({ kind: "cancelled" });
    expect(calls).toBe(1);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it("still retries a transient failure when nothing was cancelled", async () => {
    let calls = 0;
    const out = await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new AgentError("network", "blip");
        return "ok";
      },
      { policy: { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2 } },
    );
    expect(out).toBe("ok");
    expect(calls).toBe(3);
  });
});

describe("parseRetryAfter", () => {
  const at = (v: string) => parseRetryAfter(new Headers({ "retry-after": v }));
  it("reads seconds and dates, never a negative wait", () => {
    expect(at("120")).toBe(120);
    expect(at("-5")).toBe(0);
    expect(at("Mon, 01 Jan 2001 00:00:00 GMT")).toBe(0);
    expect(at("soon")).toBeUndefined();
  });
});
