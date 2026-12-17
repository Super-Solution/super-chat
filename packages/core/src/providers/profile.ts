// Public provider profiles describe an endpoint without carrying its secret.
// A profile is safe to render in a picker or persist in localStorage; the API
// key stays in a Transport (direct/BYOK) or in createProxyHandler (server).

import { createDirectTransport, type DirectTransportConfig } from "../transport/direct.js";
import type { Transport } from "../transport/types.js";
import { createAnthropicProvider } from "./anthropic/adapter.js";
import { createGeminiProvider } from "./gemini/adapter.js";
import { createOpenAIProvider } from "./openai/adapter.js";
import type { ModelInfo, Provider, ProviderCapabilities } from "./types.js";
import { withMessageLimit } from "./wrap.js";

export type ProviderProtocol = "openai-responses" | "openai-chat" | "anthropic-messages" | "gemini-generate";

export type ProviderProfile = {
  /** Stable routing id. It must match the proxy provider key in proxy mode. */
  id: string;
  label: string;
  protocol: ProviderProtocol;
  /** Provider API root including its version prefix, without a trailing slash. */
  baseUrl: string;
  models?: ModelInfo[];
  capabilities?: Partial<ProviderCapabilities>;
  /**
   * The most messages one request may hold, when the endpoint refuses more (Super Router takes 100). The provider
   * built from the profile leaves out the oldest messages to stay under it, keeping the person's last message
   * (see `withMessageLimit`). Absent: no limit is applied.
   */
  maxMessages?: number;
};

export const OPENAI_OFFICIAL_PROFILE: ProviderProfile = {
  id: "openai",
  label: "OpenAI",
  protocol: "openai-responses",
  baseUrl: "https://api.openai.com/v1",
};

export const ANTHROPIC_OFFICIAL_PROFILE: ProviderProfile = {
  id: "anthropic",
  label: "Anthropic",
  protocol: "anthropic-messages",
  baseUrl: "https://api.anthropic.com/v1",
};

/**
 * The Gemini API. Behind createProxyHandler the provider entry needs
 * `authStyle: "x-goog-api-key"` and `allowPaths: ["POST /models/*", "GET /models"]`
 * (generation, and the live list `listModels()` reads).
 */
export const GEMINI_OFFICIAL_PROFILE: ProviderProfile = {
  id: "gemini",
  label: "Gemini",
  protocol: "gemini-generate",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
};

export function createOpenAICompatibleProfile(
  profile: Omit<ProviderProfile, "protocol"> & { protocol?: "openai-chat" },
): ProviderProfile {
  return normalizeProviderProfile({ ...profile, protocol: "openai-chat" });
}

/** Normalize user-authored profile fields and reject unsafe/ambiguous roots. */
export function normalizeProviderProfile(profile: ProviderProfile): ProviderProfile {
  if (typeof profile !== "object" || profile === null) throw new Error("Provider profile must be an object.");
  if (typeof profile.id !== "string") throw new Error("Provider profile id must be a string.");
  if (typeof profile.label !== "string") throw new Error("Provider profile label is required.");
  if (typeof profile.baseUrl !== "string") throw new Error("Provider profile baseUrl must be an absolute URL.");
  const id = profile.id.trim();
  const label = profile.label.trim();
  if (!id || !/^[a-z0-9][a-z0-9._-]*$/i.test(id)) {
    throw new Error("Provider profile id must use letters, numbers, dots, underscores, or hyphens.");
  }
  if (!label) throw new Error("Provider profile label is required.");
  if (profile.maxMessages !== undefined && (typeof profile.maxMessages !== "number" || !Number.isInteger(profile.maxMessages) || profile.maxMessages < 1)) {
    throw new Error("Provider profile maxMessages must be a whole number of at least 1.");
  }

  let url: URL;
  try {
    url = new URL(profile.baseUrl);
  } catch {
    throw new Error("Provider profile baseUrl must be an absolute URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Provider profile baseUrl must use http or https.");
  }
  if (url.username || url.password) {
    throw new Error("Provider profile baseUrl cannot contain credentials.");
  }
  if (url.search || url.hash) {
    throw new Error("Provider profile baseUrl cannot include a query or fragment.");
  }

  // Built from the parts: a bare `?` or `#` (an empty query or fragment) is not in `search`/`hash` but would stay in
  // `toString()`, and every endpoint path is appended to this root.
  let end = url.pathname.length;
  while (end > 0 && url.pathname.charCodeAt(end - 1) === 47) end--;
  return {
    ...profile,
    id,
    label,
    baseUrl: url.origin + url.pathname.slice(0, end),
  };
}

/** Build the wire adapter for a profile. Credentials remain in the transport. */
export function createProviderFromProfile(profileInput: ProviderProfile, transport: Transport): Provider {
  const profile = normalizeProviderProfile(profileInput);
  const common = {
    transport,
    id: profile.id,
    label: profile.label,
    ...(profile.models ? { models: profile.models } : {}),
    ...(profile.capabilities ? { capabilities: profile.capabilities } : {}),
  };

  const provider =
    profile.protocol === "anthropic-messages"
      ? createAnthropicProvider(common)
      : profile.protocol === "gemini-generate"
        ? createGeminiProvider(common)
        : createOpenAIProvider({ ...common, dialect: profile.protocol === "openai-chat" ? "chat" : "responses" });
  return profile.maxMessages === undefined ? provider : withMessageLimit(provider, { maxMessages: profile.maxMessages });
}

export type ProfileDirectTransportConfig = Omit<DirectTransportConfig, "baseUrl" | "authStyle">;

/** Build a BYOK/server-direct transport with the profile's URL and auth style. */
export function createDirectTransportForProfile(
  profileInput: ProviderProfile,
  config: ProfileDirectTransportConfig,
): Transport {
  const profile = normalizeProviderProfile(profileInput);
  return createDirectTransport({
    ...config,
    baseUrl: profile.baseUrl,
    ...(profile.protocol === "anthropic-messages" ? { authStyle: "x-api-key" as const } : {}),
    ...(profile.protocol === "gemini-generate" ? { authStyle: "x-goog-api-key" as const } : {}),
  });
}
