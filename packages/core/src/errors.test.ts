import { describe, expect, it } from "vitest";
import { toAgentError } from "./errors.js";

describe("toAgentError on a stream's own error event", () => {
  it("uses the event's message, never [object Object]", () => {
    const err = toAgentError({ message: "The model overloaded", code: "server_error" }, "openai");
    expect(err.message).toBe("The model overloaded");
    expect(err.kind).toBe("overloaded");
    expect(err.retryable).toBe(true);
  });
  it("classifies by the provider's code", () => {
    expect(toAgentError({ message: "x", code: "rate_limit_exceeded" }).kind).toBe("rate-limit");
    expect(toAgentError({ message: "x", code: "overloaded_error" }).kind).toBe("overloaded");
    expect(toAgentError({ message: "x", code: "invalid_api_key" }).kind).toBe("auth");
    expect(toAgentError({ message: "x", code: "context_length_exceeded" }).kind).toBe("context-length");
    expect(toAgentError({ message: "x", code: "invalid_upstream_event" }).kind).toBe("unknown");
  });
  it("still gives a sentence for an object without a message", () => {
    expect(toAgentError({ code: "server_error" }).message).not.toContain("[object Object]");
    expect(toAgentError({}).message).toBe("Unknown error.");
  });
});
