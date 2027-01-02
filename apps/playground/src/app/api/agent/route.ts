// The BFF proxy route. This is the whole server side of the default transport.
//
// Note what is NOT here: no request building, no streaming logic, no provider
// knowledge. The adapter runs in the browser and describes the call it wants;
// this route decides whether that call is allowed and attaches the key. That
// split is why the same adapter code works BYOK-direct and server-proxied.

import { createProxyHandler } from "@supersolutions/super-harness-server/host";

export const runtime = "nodejs";
// Streaming responses must not be buffered or cached by the framework.
export const dynamic = "force-dynamic";

const handler = createProxyHandler({
  providers: {
    openai: {
      baseUrl: process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
      apiKey: () => {
        const key = process.env.OPENAI_API_KEY;
        if (!key) throw new Error("OPENAI_API_KEY is not set. Copy .env.example to .env.local and fill it in.");
        return key;
      },
      // The allowlist is the security boundary. Without it this route is an open
      // relay for the key — anyone who can reach it could call /fine_tuning,
      // /files, or any other endpoint on your account.
      allowPaths: [
        "/responses",
        "/responses/*",
        "/responses/*/cancel",
        "/chat/completions",
        "/models",
        "POST /images/generations",
        // Method-scoped on purpose: uploads only. A bare "/files" would also
        // open GET /files (list every file on the account) and DELETE.
        "POST /files",
      ],
    },
    oneapi: {
      // Deliberately server-configured. Accepting an arbitrary browser-supplied
      // Base URL here would turn this route into an SSRF primitive.
      baseUrl: process.env.OPENAI_COMPATIBLE_BASE_URL ?? "https://oneapi.example.com/v1",
      apiKey: () => {
        const key = process.env.OPENAI_COMPATIBLE_API_KEY;
        if (!key) throw new Error("OPENAI_COMPATIBLE_API_KEY is not set. Add one to .env.local.");
        return key;
      },
      allowPaths: ["POST /chat/completions", "/models", "POST /images/generations"],
    },
    anthropic: {
      baseUrl: process.env.ANTHROPIC_BASE_URL ?? "https://api.anthropic.com/v1",
      apiKey: () => {
        const key = process.env.ANTHROPIC_API_KEY;
        if (!key) throw new Error("ANTHROPIC_API_KEY is not set. Add one to .env.local.");
        return key;
      },
      // Anthropic authenticates with x-api-key, not a Bearer header.
      authStyle: "x-api-key",
      allowPaths: ["POST /messages"],
    },
    gemini: {
      baseUrl: process.env.GEMINI_BASE_URL ?? "https://generativelanguage.googleapis.com/v1beta",
      apiKey: () => {
        const key = process.env.GEMINI_API_KEY;
        if (!key) throw new Error("GEMINI_API_KEY is not set. Add one to .env.local.");
        return key;
      },
      // An API key rides in x-goog-api-key; Bearer is for OAuth tokens.
      authStyle: "x-goog-api-key",
      // One segment is "{model}:generateContent" or "{model}:streamGenerateContent";
      // GET /models is the live model list behind listModels().
      allowPaths: ["POST /models/*", "GET /models"],
    },
  },
  // A real deployment authenticates the session and meters here. The playground
  // is single-user and local, so it only refuses when the key is missing.
  authorize: (_req, envelope) => {
    const credentials = {
      openai: [Boolean(process.env.OPENAI_API_KEY), "OPENAI_API_KEY"],
      oneapi: [
        Boolean(process.env.OPENAI_COMPATIBLE_API_KEY && process.env.OPENAI_COMPATIBLE_BASE_URL),
        "OPENAI_COMPATIBLE_BASE_URL and OPENAI_COMPATIBLE_API_KEY",
      ],
      anthropic: [Boolean(process.env.ANTHROPIC_API_KEY), "ANTHROPIC_API_KEY"],
      gemini: [Boolean(process.env.GEMINI_API_KEY), "GEMINI_API_KEY"],
    } as const;
    const [configured, name] = credentials[envelope.provider as keyof typeof credentials] ?? [false, "provider API key"];
    return (
      configured ||
      new Response(
        JSON.stringify({ error: { message: `Server has no ${name}. Add one to .env.local, or switch this page to BYOK mode.` } }),
        { status: 503, headers: { "content-type": "application/json" } },
      )
    );
  },
});

export async function POST(request: Request): Promise<Response> {
  return handler(request);
}
