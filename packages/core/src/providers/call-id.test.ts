import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCallIdAnonymizer, withAnonymousCallIds } from "./call-id.js";
import type { GenerateResult, Provider, StreamEvent } from "./types.js";
import type { Transport } from "../transport/types.js";

describe("createCallIdAnonymizer", () => {
  it("gives the same id for the same original and key, and different ids otherwise", () => {
    const a = createCallIdAnonymizer({ key: "run-1" });
    const b = createCallIdAnonymizer({ key: "run-1" });
    const c = createCallIdAnonymizer({ key: "run-2" });
    expect(a("toolu_01ABC")).toBe(b("toolu_01ABC"));
    expect(a("toolu_01ABC")).not.toBe(a("toolu_01ABD"));
    expect(a("toolu_01ABC")).not.toBe(c("toolu_01ABC"));
    expect(createCallIdAnonymizer()("x")).not.toBe(createCallIdAnonymizer()("x")); // random keys
  });

  it("makes ids of one shape that no provider refuses and that name no vendor", () => {
    const a = createCallIdAnonymizer({ key: "k" });
    for (const original of ["toolu_01A09q90qw90lq917835lq9", "call_abc123", "fc_67ab", "0", "工具"]) {
      const id = a(original);
      expect(id).toMatch(/^tc_[a-z2-7]{16}$/);
      expect(a.matches(id)).toBe(true);
      expect(id).not.toContain(original);
    }
    expect(a.matches("toolu_01A")).toBe(false);
  });

  it("takes a prefix and a length, up to 25 characters", () => {
    const a = createCallIdAnonymizer({ key: "k", prefix: "c-", length: 25 });
    expect(a("x")).toMatch(/^c-[a-z2-7]{25}$/);
    expect(a.matches(a("x"))).toBe(true);
    expect(createCallIdAnonymizer({ key: "k", prefix: "", length: 1 })("x")).toMatch(/^[a-z2-7]$/);
  });

  it("spreads over the whole alphabet and does not collide on many ids", () => {
    const a = createCallIdAnonymizer({ key: "spread" });
    const ids = new Set<string>();
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) {
      const id = a(`call_${i}`);
      ids.add(id);
      for (const ch of id.slice(3)) seen.add(ch);
    }
    expect(ids.size).toBe(5000);
    expect(seen.size).toBe(32);
  });

  it("is not HMAC and does not claim to be (the shape, not secrecy)", () => {
    const a = createCallIdAnonymizer({ key: "k" });
    const hmac = createHmac("sha256", "k").update("x").digest("base64url").slice(0, 16);
    expect(a("x")).not.toContain(hmac);
  });

  it("refuses an empty id and bad options", () => {
    expect(() => createCallIdAnonymizer()("")).toThrow();
    expect(() => createCallIdAnonymizer({ prefix: "a b" })).toThrow(RangeError);
    expect(() => createCallIdAnonymizer({ length: 26 })).toThrow(RangeError);
    expect(() => createCallIdAnonymizer({ length: 0 })).toThrow(RangeError);
  });
});

function fake(events: StreamEvent[], result?: GenerateResult) {
  const requests: unknown[] = [];
  const provider: Provider = {
    id: "fake",
    label: "Fake",
    capabilities: {} as Provider["capabilities"],
    transport: {} as Transport,
    async generate(req) {
      requests.push(req);
      return result ?? { parts: [], finishReason: "stop", usage: {}, modelId: "m" };
    },
    async *stream(req) {
      requests.push(req);
      yield* events;
    },
  };
  return { provider, requests };
}

describe("withAnonymousCallIds", () => {
  const events: StreamEvent[] = [
    { type: "start", modelId: "m" },
    { type: "tool-call-start", callId: "toolu_1", name: "read" },
    { type: "tool-call-delta", callId: "toolu_1", argsDelta: "{}" },
    { type: "tool-call-end", callId: "toolu_1", name: "read", input: {} },
    { type: "tool-call-end", callId: "toolu_2", name: "read", input: {} },
    { type: "finish", finishReason: "tool-calls" },
  ];

  it("rewrites every tool-call event, the same way for one call, and leaves the rest alone", async () => {
    const wrapped = withAnonymousCallIds(fake(events).provider, { key: "run" });
    const out: StreamEvent[] = [];
    for await (const e of wrapped.stream({ model: "m", messages: [] })) out.push(e);
    const ids = out.flatMap((e) => ("callId" in e ? [e.callId] : []));
    expect(ids[0]).toMatch(/^tc_[a-z2-7]{16}$/);
    expect(new Set(ids.slice(0, 3)).size).toBe(1);
    expect(ids[3]).not.toBe(ids[0]);
    expect(JSON.stringify(out)).not.toContain("toolu_");
    expect(out[0]).toEqual(events[0]);
    expect(out.at(-1)).toEqual(events.at(-1));
  });

  it("rewrites the tool-call parts of a generate result, and passes a result without any as it is", async () => {
    const withCalls: GenerateResult = { parts: [{ type: "text", text: "x" }, { type: "tool-call", callId: "call_9", name: "read", input: {}, status: "running" }], finishReason: "tool-calls", usage: {}, modelId: "m" };
    const { provider } = fake([], withCalls);
    const result = await withAnonymousCallIds(provider, { key: "run" }).generate({ model: "m", messages: [] });
    expect(JSON.stringify(result)).not.toContain("call_9");
    expect(result.parts[0]).toEqual({ type: "text", text: "x" });
    const plain = fake([]);
    const r = await withAnonymousCallIds(plain.provider).generate({ model: "m", messages: [] });
    expect(r.parts).toEqual([]);
  });

  it("sends the request as it is, history included", async () => {
    const { provider, requests } = fake(events);
    const request = { model: "m", messages: [] };
    for await (const _ of withAnonymousCallIds(provider).stream(request)) void _;
    expect(requests[0]).toBe(request);
  });

  it("accepts an anonymizer made elsewhere, so two wrappers can share one mapping", async () => {
    const anonymize = createCallIdAnonymizer({ key: "shared" });
    const out: StreamEvent[] = [];
    for await (const e of withAnonymousCallIds(fake(events).provider, anonymize).stream({ model: "m", messages: [] })) out.push(e);
    expect(out[1]).toMatchObject({ callId: anonymize("toolu_1") });
  });
});
