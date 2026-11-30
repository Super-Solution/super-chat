import { describe, expect, it } from "vitest";
import { createProxyHandler } from "./handler.js";

const seen: string[] = [];
const fakeFetch = (async (url: string, init: { method: string }) => {
  seen.push(`${init.method} ${url}`);
  return new Response("ok");
}) as unknown as typeof fetch;
const handler = createProxyHandler({
  providers: { p: { baseUrl: "https://up.example/v1", apiKey: "K", allowPaths: ["/things", "PATCH /things/*"] } },
  fetchImpl: fakeFetch,
});
const call = (method: unknown, path = "/things") =>
  handler(new Request("http://x/proxy", { method: "POST", body: JSON.stringify({ provider: "p", path, method }) }));

describe("proxy envelope method", () => {
  it("is upper-cased, so a lower-case patch matches its allowlist entry and reaches fetch as PATCH", async () => {
    seen.length = 0;
    expect((await call("patch", "/things/1")).status).toBe(200);
    expect(seen).toEqual(["PATCH https://up.example/v1/things/1"]);
  });
  it("must be a plain token: anything else is the client's 400, not an upstream 502", async () => {
    for (const method of ["GET /x", "GE T", "", "CONNECT", "trace", "A".repeat(40), "GÉT"]) {
      seen.length = 0;
      const r = await call(method);
      expect([method, r.status]).toEqual([method, 400]);
      expect(seen).toEqual([]);
    }
  });
});
