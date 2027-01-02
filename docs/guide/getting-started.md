# Getting started

By the end of this page you have an agent that streams a reply, calls a tool, and
answers with a card — wired the way a real host wires it, not a toy loop.

## Install

```bash
pnpm add @supersolutions/super-harness-core @supersolutions/super-chat-client @supersolutions/super-chat-react @supersolutions/super-chat-ui
pnpm add @supersolutions/super-harness-server # the proxy route in step 1 (your server only)
```

`core` is isomorphic and has no React and no LLM SDK dependency. `client`, `react` and `ui`
are additive — a server-side or CLI host installs `core` alone.

```ts
import "@supersolutions/super-chat-ui/styles.css";   // if you use the UI kit
```

## 1. The proxy route

Your API key belongs on a server. The adapter runs in the browser, describes the
call it wants, and this route decides whether that call is allowed and attaches
the credential. That split is why the same adapter code works both proxied and
BYOK-direct.

```ts
// app/api/agent/route.ts  (Next.js App Router)
import { createProxyHandler } from "@supersolutions/super-harness-server/host";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";   // streaming must not be buffered or cached

const handler = createProxyHandler({
  providers: {
    openai: {
      baseUrl: "https://api.openai.com/v1",
      apiKey: () => {
        const key = process.env.OPENAI_API_KEY;
        if (!key) throw new Error("OPENAI_API_KEY is not set.");
        return key;
      },
      allowPaths: [
        "/responses",
        "/responses/*",
        "/responses/*/cancel",
        "/chat/completions",
        "POST /files",
      ],
    },
  },
});

export async function POST(request: Request) {
  return handler(request);
}
```

> **`allowPaths` is the security boundary, not a tidiness feature.** Without it
> this route is an open relay for your key: anything that can reach it could call
> `/fine_tuning`, list `/files`, or hit any other endpoint on your account. Note
> `POST /files` is method-scoped — a bare `/files` would also open `GET /files`
> (list every file on the account) and `DELETE`.

`authorize` is where a real deployment authenticates the session and meters usage:

```ts
authorize: (req, envelope) => {
  const session = getSession(req);
  if (!session) return new Response("Unauthorized", { status: 401 });
  return true;
},
```

## 2. Wire the subsystems

Four registries and a context builder. Declare them once as module singletons —
a fresh registry per render looks identical in a table and is dead everywhere else.

```ts
// agent/setup.ts
import {
  BUILTIN_CARDS, CardRegistry, ContextBuilder, SkillRegistry, ToolRegistry,
  createBuiltinTools, createOpenAIProvider, createProxyTransport,
} from "@supersolutions/super-harness-core";

export const cards  = new CardRegistry(BUILTIN_CARDS);
export const skills = new SkillRegistry(MY_SKILLS, { maxMatched: 3 });

export const tools = new ToolRegistry();
// `visualize`, `updateCard` and `loadSkill` — always-available reads.
tools.registerAll(createBuiltinTools({ cards, skills }), ["observer"]);
tools.register(getWeather, ["observer"]);
tools.register(sendInvoice, ["executor"]);   // acts on the world: higher tier

export const contextBuilder = new ContextBuilder({
  skills,
  contextWindow: 128_000,
  maxOutputTokens: 4_000,
  keepRecent: 8,
  identity: "You are a support agent for Acme. Today is 20 August 2026.",
});

const transport = createProxyTransport({ url: "/api/agent" });
export const provider = createOpenAIProvider({ transport, dialect: "responses" });
```

The second argument to `register` is the **preset list**. A tool registered with
no preset is invisible until a skill unlocks it, and a tool in `["executor"]`
stays invisible until that preset is enabled for the run. Presets are allowlists,
never blocklists — see [`tools/types.ts`](https://github.com/Super-Solution/super-harness/blob/main/packages/core/src/tools/types.ts).

## 3. Run a turn

`runAgent` is an async generator. No React, no DOM — this works in a test, a CLI,
or a queue worker.

```ts
import { runAgent, userMessage } from "@supersolutions/super-harness-core";

const messages = [userMessage("What's the weather in Taipei?")];

for await (const event of runAgent(messages, {
  provider,
  model: "gpt-5.2",
  contextBuilder,
  tools,
  toolResolution: { presets: ["observer"] },
})) {
  switch (event.type) {
    case "context-built": console.log(event.trace.entries); break;
    case "text-delta":    process.stdout.write(event.delta); break;
    case "tool-call":     console.log("→", event.name, event.input); break;
    case "card":          console.log("card:", event.card.spec.kind); break;
    case "run-finish":    console.log("\n", event.usage); break;
  }
}
```

The full event union is in [`runtime/events.ts`](https://github.com/Super-Solution/super-harness/blob/main/packages/core/src/runtime/events.ts);
`context-built` is the one worth wiring first, because it is the entire "why did
it send that" answer.

When a step calls several tools, they run in parallel and each `tool-result`
arrives as soon as its tool finishes, so results come in completion order, not
call order. Match a result to its call by `callId`, never by position. The
history written back for the next step keeps call order.

## 4. Or render it

In React, `AgentClient` owns the thread and drives `runAgent` for you; the hooks
are fine-grained selectors over it, so a component reading only `status` doesn't
re-render on every streamed token.

```tsx
"use client";
import { AgentClient } from "@supersolutions/super-chat-client";
import { AgentProvider } from "@supersolutions/super-chat-react";
import { BUILTIN_RENDERERS, CardRendererProvider, Composer, Thread } from "@supersolutions/super-chat-ui";
import { contextBuilder, provider, tools } from "@/agent/setup";
import { useMemo } from "react";

export default function Chat() {
  const client = useMemo(() => new AgentClient({
    provider,
    model: "gpt-5.2",
    contextBuilder,
    tools,
    toolResolution: { presets: ["observer"] },
  }), []);

  return (
    <AgentProvider client={client}>
      <CardRendererProvider renderers={BUILTIN_RENDERERS}>
        <Thread />
        <Composer placeholder="Ask me anything…" />
      </CardRendererProvider>
    </AgentProvider>
  );
}
```

`CardRendererProvider` is not optional decoration: it is what guarantees every
card kind the model can emit has somewhere to render. Pass `BUILTIN_RENDERERS`
and override individual kinds by key — see [`cards/index.ts`](../../packages/bindings/react-ui/src/cards/index.ts).

A card kind of your own takes both halves too: a definition in the registry and a renderer under the same key.
Write the definition with `defineCardKind`, so its `validate` also enforces the types its `schema` declares (your
own `validate` runs first and its error wins; leave it out when the types are the whole check). A spec of the
wrong shape then goes back to the model as an error it can fix instead of reaching a renderer that cannot draw it.

```ts
import { defineCardKind } from "@supersolutions/super-harness-core";

cards.register(defineCardKind({
  kind: "ticket",
  summary: "One item with a status and an owner",   // what the model reads when choosing: no domain nouns
  schema: { type: "object", properties: { title: { type: "string" }, status: { type: "string" } } },
  // Types come from the schema. Required fields, enums and lengths are your own validate's job:
  validate: (spec) => (spec as { title?: unknown }).title ? { ok: true } : { ok: false, error: "ticket.title is required." },
}));
// <CardRendererProvider renderers={{ ...BUILTIN_RENDERERS, ticket: TicketCard }}>
```

In development, `CardRendererProvider` warns once in the console for each registered kind that has no renderer, so
a missing one shows up when the page mounts rather than when the model first sends that card.

To keep the kind and its view in one place, draw the view with the `Card.*` primitives the built-ins use and pair the
two with `defineCardView`: see [Custom cards](custom-cards.md).

### Run settings

`AgentClient` takes the whole `RunConfig` of `runAgent` (the same fields reach the model whether a host calls the client or the loop directly), so a React host gets no less control than a server. Beyond the required `provider`, `model`, `contextBuilder`, `tools` and `toolResolution`:

| setting | what it does |
| --- | --- |
| `maxSteps`, `stopWhen` | bound the model-and-tool loop |
| `repeatGuard` | block a tool call the model already made with the same input this run ([details](server-run.md#models-that-go-round-in-circles)) |
| `temperature`, `topP`, `stopSequences`, `maxOutputTokens`, `reasoning` | passed to the model as given |
| `toolChoice`, `responseFormat` | force a tool or a structured answer |
| `providerTools` | provider-hosted tools (web search, code interpreter), keyed by provider id |
| `providerOptions` | the per-provider escape hatch, keyed by provider id |
| `toolTimeoutMs` | how long one tool call may run |
| `useServerHistory` | chain through the provider's stored response instead of resending history, when the provider supports it (fewer input tokens on long tool loops) |
| `onHostTool` | runs a tool that has no `execute` (browser-side capabilities) |
| `initialMessages`, `initialHeadId` | hydrate the client from a saved thread: a plain list or a `parentId` tree, and the active branch's leaf (default: the last message) |

## Where to go next

You now have the shape. Each subsystem has a live panel in the playground, and
the pages for them are still being written:

| subsystem | panel | reference for now |
| --- | --- | --- |
| Wire format, dialects, background jobs | `/requests` | [engine README](https://github.com/Super-Solution/super-harness/tree/main/packages/core#readme) |
| Why the model knew that | `/skills` | [Context assembly](context.md) |
| Prompt units with triggers | `/skills` | [`skills/types.ts`](https://github.com/Super-Solution/super-harness/blob/main/packages/core/src/skills/types.ts) |
| Capability boundaries | `/tools` | [`tools/types.ts`](https://github.com/Super-Solution/super-harness/blob/main/packages/core/src/tools/types.ts) |
| Visual answers | `/cards` | [`cards/builtin.ts`](https://github.com/Super-Solution/super-harness/blob/main/packages/core/src/cards/builtin.ts) |
| Hooks and the UI kit | `/run` | [react README](../../packages/bindings/react/README.md) · [ui README](../../packages/bindings/react-ui/README.md) |

Both type files above are written to be read — the comment at the top of each is
the design rationale, not an apology for the code below it.
