import { createOpenAICompatibleEmbedder, type Embedder } from "@supersolutions/super-harness-core";

export type SuperRouterEmbedderConfig = {
  /** Origin of the Super Router server, e.g. "https://router.example.com". */
  baseUrl: string;
  /** A Super Router API key with the `invoke` scope. Keep it server-side; the browser should use a proxy. */
  apiKey: string;
  /** The Super Router Service id that serves embeddings, sent as `model`. */
  service: string;
  /** Requested vector size, for models that can shorten theirs. */
  dimensions?: number;
  /** Most texts per request. Default 96. */
  batchSize?: number;
  fetch?: typeof fetch;
};

/**
 * An `Embedder` over Super Router's OpenAI-compatible `POST /v1/embeddings`, routed, limited and
 * billed like any other call to the Service. Same request and reply as OpenAI's embeddings API.
 */
export function createSuperRouterEmbedder(config: SuperRouterEmbedderConfig): Embedder {
  return createOpenAICompatibleEmbedder({
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    model: config.service,
    path: "/v1/embeddings",
    id: `super-router:${config.service}${config.dimensions ? `:${config.dimensions}` : ""}`,
    ...(config.dimensions ? { dimensions: config.dimensions } : {}),
    ...(config.batchSize ? { batchSize: config.batchSize } : {}),
    ...(config.fetch ? { fetch: config.fetch } : {}),
  });
}
