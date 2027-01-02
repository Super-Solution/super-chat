# Actions: define once, call from anywhere

An **action** is a tool written once: its name, input schema, handler, side and the presets that
grant it. The same definition then serves four callers:

| caller | how | asks for confirmation with |
| --- | --- | --- |
| the agent | `action.toTool()`, or `registerActions(registry, actions)` | the approval card |
| your UI | `useAction(action)` (react) → `AgentClient.invokeTool` | the same approval card |
| HTTP | `createActionHandler` (server): `POST /actions/:name` | a `409 needs_confirmation`, then `authorize` |
| MCP | `createMcpServer` (server): `tools/list`, `tools/call` | MCP elicitation, or `authorize` |

All four go through `executeToolCall`, so there is one gate, not four:

- **Presets grant authority.** An action is reachable only when one of its `presets` is enabled
  (`toolResolution.presets` in the client, `presets` on the server). An action with no presets is
  private: a skill can surface it to the agent, but the UI, HTTP and MCP paths have no skills and
  never reach it. `deny` is applied last everywhere.
- **The schema is checked before anything runs**, and an invalid call fails with the problems in
  words a model (or a developer) can act on.
- **`side: "confirm"` never runs without an explicit yes.** Each caller asks the way it can; a
  caller that cannot ask is refused.

## Define

```ts
import { defineAction } from "@supersolutions/super-harness-core";

export const requestPurchase = defineAction<{ vendor: string; amount: number }>({
  name: "requestPurchase",
  description: "Send a purchase request to a vendor.",
  input: {
    type: "object",
    required: ["vendor", "amount"],
    properties: { vendor: { type: "string" }, amount: { type: "number", minimum: 1 } },
    additionalProperties: false,
  },
  side: "confirm",
  presets: ["executor"],
  approval: (input) => ({
    title: "Send the purchase request?",
    summary: [{ label: "Vendor", value: input.vendor }, { label: "Amount", value: String(input.amount) }],
    confirmLabel: "Send",
  }),
  run: async (input, ctx) => ({ output: { requestId: "r_1" } }),
});
```

- `side` defaults to `"write"`. `presets` defaults to none (private).
- `run` returns a `ToolResult` (`{ output, card? }`) or a bare value, which becomes the output;
  `undefined` becomes `{ ok: true }`. `ctx` is the usual `ToolExecutionContext` (`vars`, `signal`,
  `requestCard`, `emitCard`).
- `approval`, `display`, `loading`, `confirmation`, `costHint`, `strict` and `render` mean what
  they mean on a `ToolDefinition`. `approval` also words the 409 body and the MCP elicitation.
- `validate: false` skips the schema check (`createAppActionTools` uses it, to keep the
  behaviour app actions always had).

## The agent

```ts
import { ToolRegistry, registerActions } from "@supersolutions/super-harness-core";

const tools = registerActions(new ToolRegistry(), [requestPurchase, lookupVendor]);
// each action lands in its own presets; toolResolution: { presets: ["observer", "executor"] }
```

`requestPurchase.toTool()` gives the plain `ToolDefinition` if you register it yourself.
`AppAction` and `createAppActionTools` are now built on `defineAction`; their API is unchanged.

## Your UI

```tsx
import { useAction } from "@supersolutions/super-chat-react";

function RequestButton({ vendor, amount }: { vendor: string; amount: number }) {
  const purchase = useAction(requestPurchase, { label: "Request purchase" });
  return (
    <button disabled={!purchase.available} onClick={() => purchase.run({ vendor, amount })}>
      {purchase.state === "running" ? "Waiting…" : "Request"}
    </button>
  );
}
```

`run` calls `client.invokeTool(name, input, { label })`, which:

1. refuses while a turn is running, and refuses anything an enabled preset does not grant or whose
   input does not match (`state: "refused"`, with a `message`);
2. records the press as a user message (metadata `uiAction`, which `Thread` draws as a press, not
   a sentence) so the next model turn knows what happened;
3. runs the tool through the same executor, approval card and metering as a model's call
   (metering `trigger: "ui-action"`), and commits the turn with `origin: "ui"`.

It resolves with `{ state: "done" | "failed" | "cancelled" | "refused", output?, failure?, message? }`
and never throws for a refusal. `available` is false when no enabled preset grants the action and
while a turn (or this action's approval) is in progress. A client made with `serverRunConfig` has
an empty registry, so every `invokeTool` is refused there.

`invokeTool` also takes `origin: "card"`, which is how a card refreshes its data from its `source`: read tools only, no
transcript entry, no turn. See [Custom cards](custom-cards.md).

## HTTP

```ts
import { createActionHandler } from "@supersolutions/super-harness-server/host";

const actions = createActionHandler({
  actions: [requestPurchase, lookupVendor],
  presets: ["observer", "executor"],
  basePath: "/api/actions",
  authorize: async (request, call) => {
    const session = await readSession(request);
    if (!session) return new Response("Sign in first", { status: 401 });
    return { vars: { userId: session.userId }, confirmed: await session.approved(call) };
  },
});
export const GET = actions;   // Next.js: app/api/actions/[[...name]]/route.ts
export const POST = actions;
```

| status | body |
| --- | --- |
| 200 | `{ ok: true, output, card? }` |
| 400 | `{ ok: false, error: "invalid_input", message, problems }`, or `invalid_json` |
| 401 / any | whatever `Response` `authorize` returned |
| 403 | `{ ok: false, error: "forbidden" }` when `authorize` returned `false`; also a declined action |
| 404 | `{ ok: false, error: "unknown_action" }`: not defined, or not granted by an enabled preset |
| 409 | `{ ok: false, error: "needs_confirmation", approval }` for a `confirm` action not confirmed |
| 413 | body over `maxBodyBytes` (default 1 MiB) |
| 500 / 504 | `{ ok: false, error, failure, output }`: the action ran and failed, or timed out |

`GET {basePath}` lists the exposed actions (`name`, `description`, `input`, `side`).

A `confirm` action runs only when `authorize` returns `{ confirmed: true }`. The 409's `approval` is
the approval card's spec (`title`, `description`, `summary`, `confirmLabel`), so your client can show
it, get a yes, and call again with whatever your `authorize` reads as that yes. Any other question the
action asks mid-run (`ctx.requestCard`) is declined: there is nobody to put it to over HTTP.

**`authorize` is required as soon as anything exposed is not a read.** `createActionHandler` throws
when it is created without `authorize` and any action the presets grant is `side: "write"` or
`"confirm"`; the message names those actions. Exposure that is all reads may leave it out, and then
anyone who can reach the route can run those reads. A tool a host registry gains after the handler
was made is checked again on each call: a non-read tool with no `authorize` answers 403.

## MCP

```ts
import { createMcpServer } from "@supersolutions/super-harness-server/host";

const mcp = createMcpServer({
  name: "purchasing",
  actions: [requestPurchase, lookupVendor],   // or registry: an existing ToolRegistry
  presets: ["observer", "executor"],
  instructions: "Look vendors up before requesting a purchase.",
  authenticate: (request) => request.headers.get("authorization") === `Bearer ${process.env.MCP_TOKEN}`,
  authorize: async (request, call) => ({ vars: { userId: await userFor(request) } }),   // required: requestPurchase is not a read
});

// Streamable HTTP (Next.js: app/api/mcp/route.ts)
export const POST = mcp.handle;
export const GET = mcp.handle;      // 405: this server opens no standalone stream
export const DELETE = mcp.handle;   // ends the session

// or stdio, in its own process (nothing else may write to stdout)
await mcp.serveStdio({ input: process.stdin, output: process.stdout });
```

It speaks the slice of the protocol core's `McpClient` speaks (`initialize`,
`notifications/initialized`, `ping`, `tools/list`, `tools/call`), protocol versions `2025-06-18`,
`2025-03-26` and `2024-11-05`, with the same hand-rolled wire types and no SDK.

- **`authorize`** is required, as for HTTP, whenever a listed tool is not `side: "read"`:
  `createMcpServer` throws without it. Over stdio its `request` is `undefined`. A read-only server
  may leave it out.
- **`tools/list`** returns what the presets grant, minus `deny`, the conversation tools
  (`visualize`, surfaces, `loadSkill`) and host-executed tools. Each carries
  `annotations.readOnlyHint` and `_meta["superchat/side"]`.
- **`tools/call`** on a tool that is not listed is a JSON-RPC `-32602 Unknown tool`, the same answer
  as for a name that does not exist. Invalid arguments and `authorize` refusals come back as tool
  errors (`isError: true`) the client's model can read.
- **Confirmation.** For a `confirm` tool the server sends `elicitation/create` on the call's SSE
  response: the approval card's wording as `message`, and a single boolean `confirm` (titled with
  `confirmLabel`, default `true`). It runs on `accept` unless `confirm` is `false`; `decline`,
  `cancel`, a timeout (`elicitationTimeoutMs`, default 5 minutes) or a closed session run nothing.
  A tool's own `ctx.requestCard` with a `form` card is elicited the same way (fields become the
  requested schema). `authorize` returning `{ confirmed: true }` answers the approval without
  asking. A client that did not declare the `elicitation` capability, and has no confirmation from
  `authorize`, is refused.
- **Results.** An object output is `structuredContent` plus a text copy (up to 4,000 characters);
  a string is a text; a card adds one short line ("Shown in the app as a stats card: …"). Core's
  `mapMcpResult` reads it back as the same output.
- **Sessions** live in memory (`maxSessions`, default 1000, least recently used dropped). A request
  with an unknown `mcp-session-id` gets 404 and must initialize again. Requests with no session
  work, without elicitation. A browser request whose `Origin` is neither the endpoint's own nor in
  `allowOrigins` gets 403.

Exporting and importing again is lossless where it matters: `importMcpTools` on this server gives
the same tool set and schemas the presets granted, and an imported `confirm` tool asks through the
importing host's own form card (`elicitViaCard`). Construct that `McpClient` with an `onElicit`
(even one that declines): without it the client does not declare elicitation, and the server
refuses `confirm` tools rather than run them unasked.

## Let people bring their own agent

Someone connects their own Claude or Cursor to your app: the call has to run as them, you have to be
able to cut it off, and you want to know what was called. Issue them a personal access token and give
the MCP server the tokens' `authenticate`.

```ts
import {
  accessTokenSqlSchema, createAccessTokenHandler, createAccessTokens, createMcpServer, createSqlAccessTokenStore,
} from "@supersolutions/super-harness-server/host";

// Run accessTokenSqlSchema() once. `query` is your driver's: (text, params) => pool.query(text, params).
const tokens = createAccessTokens({ store: createSqlAccessTokenStore({ query }) });

// The account page: GET / POST { name, days? } / DELETE {id}, for the person in your web session.
export const tokenRoutes = createAccessTokenHandler(tokens, { subject: async (req) => (await session(req))?.userId ?? false });

export const mcp = createMcpServer({
  actions: [searchDocuments, readDocument],
  presets: ["observer"],
  authenticate: tokens.authenticate,           // Authorization: Bearer sct_…
  enabled: (who) => teamAllowsAgents(who),     // the switch; on when left out
  onCall: (record) => auditLog.insert(record), // who, which tool, how it went: never input or output
});
```

What you get without asking:

- A token is shown once; only its SHA-256 is stored. It lives 90 days unless the person asks for
  another life (at most 365), a person holds at most 20, and revoking works on the next call.
- Each call has `ctx.vars = { userId }` (change it with `vars` on `createAccessTokens`; return nothing
  there to refuse a disabled account), and `authorize` sees `call.subject`. **Permissions are still
  yours**: read and write as that person, through the same checks your web pages use.
- A session belongs to the person who opened it.
- 60 tool calls a minute per person, unknown tool names included. The count is per process: with
  several instances pass `limit` a shared counter, `(key) => msToWait`, or `createRateLimiter` numbers
  of your own. `limit: false` turns it off.

Keep the token to this door: do not accept it as a web session. Start with read-only actions; anything
else still needs `authorize`, and a `confirm` action still asks the person.

## The playground: SupWallet over MCP

SupWallet's actions are defined once in `apps/playground/src/agent/experiences/defi.ts`
(`createSupWalletActions`):

| action | side | preset |
| --- | --- | --- |
| `getPositions` | read | observer |
| `simulateAgentAction` | read | observer |
| `executeAgentAction` | confirm | executor |

The chat agent uses them as tools; in the chat the person approves on the `supwallet-action` card
first, so the chat registers `executeAgentAction` as `write` with the card's id required, rather
than asking twice. The same definitions are served at:

- `POST /api/supwallet/mcp`: the MCP server;
- `GET|POST /api/supwallet/actions[/:name]`: the HTTP handler (the demo takes the header
  `x-supwallet-confirmed: yes` as the confirmation).

Both routes expose `executeAgentAction`, so both need `authorize`. Theirs,
`supWalletDemoAuthorize` in `apps/playground/src/agent/experiences/supwallet-authorize.ts`, is for
local development only: it lets a request through when it reached a loopback host (`localhost`,
`127.0.0.1`, `[::1]`, `*.localhost`) and refuses every other one, reads included. A deployed host
checks its signed-in person there instead.

Connect Claude Code to the running playground (`pnpm dev`):

```bash
claude mcp add --transport http supwallet http://localhost:3210/api/supwallet/mcp
```

Then ask it to simulate lending 500 USDC on Scallop: `simulateAgentAction` runs directly. Ask it to
go ahead: `executeAgentAction` asks you first, as an elicitation prompt. A client version without
elicitation support is refused instead, and nothing runs. Everything is synthetic: nothing is signed
and no funds move.

To check it without a model, call it with the repo's own client:

```ts
import { McpClient, createHttpTransport } from "@supersolutions/super-harness-core";

const client = new McpClient({
  transport: createHttpTransport({ baseUrl: "http://localhost:3210/api/supwallet/mcp" }),
  onElicit: async (ask) => (console.log(ask.message), { action: "accept", content: { confirm: true } }),
});
console.log(await client.listTools());
console.log(await client.callTool("simulateAgentAction", { action: "scallop" }));
console.log(await client.callTool("executeAgentAction", { action: "scallop" }));
```

`apps/playground/src/agent/experiences/supwallet-mcp.test.ts` does the same against the route
handlers in `pnpm test`.
