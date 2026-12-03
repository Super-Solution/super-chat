import { describe, expect, it } from "vitest";
import { AgentError } from "../errors.js";
import { errorFromResponse, parseRetryAfter, withRetry } from "./retry.js";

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
    expect(at("1.5")).toBe(1.5);
    expect(at(" 7\t")).toBe(7);
    expect(at("Mon, 01 Jan 2001 00:00:00 GMT")).toBe(0);
    expect(at("soon")).toBeUndefined();
  });

  it("reads only the forms the header has: no sign, no hex or exponent, no free-form date, no blank", () => {
    for (const v of ["-5", "+5", "0x10", "1e3", "Infinity", " ", "5s", "1,5", "foo 1", "01/01/2001", "2001-01-01", "Jan 1 2001"]) {
      expect(at(v), v).toBeUndefined();
    }
  });
});

describe("errorFromResponse", () => {
  const fail = (body: string, status = 400) => errorFromResponse(new Response(body, { status }), "p");

  it("takes the provider's sentence from the shapes servers send", async () => {
    expect((await fail('{"error":{"message":"model x does not exist"}}')).message).toBe("model x does not exist");
    expect((await fail('{"error":"Invalid API key"}', 401)).message).toBe("Invalid API key");
    expect((await fail('{"message":"slow down"}', 429)).message).toBe("slow down");
    expect((await fail('{"detail":"not allowed"}', 403)).message).toBe("not allowed");
  });

  it("never prints an object as the message", async () => {
    for (const body of ['{"error":{"message":{"a":1}}}', '{"error":["x"]}', '{"message":7}', "null", "[1]", "7"]) {
      const err = await fail(body, 500);
      expect(err.message, body).not.toContain("[object Object]");
      expect(err.message, body).toMatch(/^p request failed with 500/);
    }
  });

  it("does not put a gateway's HTML error page in the chat", async () => {
    const err = await fail("<html><body><h1>502 Bad Gateway</h1></body></html>", 502);
    expect(err.message).toMatch(/^p request failed with 502/);
    expect(err.kind).toBe("overloaded");
    expect(String(err.detail)).toContain("502 Bad Gateway");
    expect((await fail("upstream connect error", 503)).message).toBe("upstream connect error");
  });
});
