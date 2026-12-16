import { describe, expect, it } from "vitest";
import { createSuperRouterEmbedder } from "./index.js";

describe("createSuperRouterEmbedder", () => {
  it("posts the OpenAI-compatible embeddings request to the router with the service as model", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const embedder = createSuperRouterEmbedder({
      baseUrl: "https://router.example.com/",
      apiKey: "sr_key",
      service: "memory-embed",
      dimensions: 2,
      fetch: (async (url: string, init: RequestInit) => {
        seen.push({ url, init });
        return Response.json({ object: "list", data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }] });
      }) as typeof fetch,
    });
    expect(await embedder.embed(["hello"])).toEqual([[0.1, 0.2]]);
    expect(seen[0]!.url).toBe("https://router.example.com/v1/embeddings");
    expect((seen[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer sr_key");
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ model: "memory-embed", input: ["hello"], dimensions: 2 });
    expect(embedder.id).toBe("super-router:memory-embed:2");
  });
});
