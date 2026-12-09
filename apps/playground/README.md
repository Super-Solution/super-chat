# @superchat/playground

Next.js 15 dev panels for the [superchat](../../README.md) monorepo — each
route isolates one capability so you can see what's available without reading
the source. Runs with **no API key**: a scripted demo transport
(`src/agent/demo-transport.ts`) replaces the network while the real adapter,
runtime, tools and context builder do the actual work.

| route | panel |
| --- | --- |
| `/` | Product gallery — three domain agents on one runtime |
| `/experiences/legal` | Counsel Workspace — clause findings from the agent's tools, citations, quoting and redlines |
| `/experiences/companion` | Milo — memory-aware companion with generated keepsakes and effects |
| `/experiences/defi` | SupWallet — simulated portfolio execution through an interactive agent card |
| `/cards` | All 23 card kinds, each beside the spec that produced it |
| `/agent-ui` | Agent surfaces — thinking, orbs, composer |
| `/skills` | Live match scoring, and the context a query assembles |
| `/tools` | Schemas, preset gating, the exposed set changing as you toggle |
| `/requests` | One request rendered into both wire dialects, side by side |
| `/app-state` | The agent reading and driving host application state |
| `/run` | A live turn with the raw event stream and context trace beside it |

Each experience is its own agent (`src/agent/experiences/`): a real
`AgentClient` with a skill, tools, a card registry and a context builder, on
the scripted transport. Its starters and its input (built with the kit's
`useComposer` or composer primitives) send real turns; what the page shows is
what the run produced. Counsel's findings come from its `flagClauses` tool and
a quoted passage is answered through `explainClause`; Milo's moments are a
registered `milo-moment` card kind and its memory is a `MemoryStore` in
context; SupWallet's proposal is a registered interactive `supwallet-action`
card that suspends the run until you confirm or decline, after which the
execution tool replaces it with its receipt. **Inspect run** reads the skill,
tools, cards, provider, model, token use and timing back from the run's events
and metering records. The token figures are what the scripted transport
reports, estimated from the request it was sent. The provider is always the
scripted one here (the model picker changes the model name the adapter sends).
x402 is illustrative only: the playground never opens a wallet or settles a
payment.

`src/agent/` holds the demo agent's setup, tools, and skills — one registry
covering contract review, marketing analytics and market data, so `/run`
shows different skills/tools loading per message through identical machinery.

## Run it

```bash
pnpm install && pnpm build   # build the workspace packages first — this app imports their dist output
pnpm dev                     # from the repo root, or: pnpm --filter @superchat/playground dev
```

For a live model instead of the scripted demo transport, add `OPENAI_API_KEY`
to `.env.local` (see `.env.example`) and switch the transport selector to
**Server proxy**, or pick **BYOK direct** and paste a key in the browser.

The provider picker also includes **OpenAI-compatible / oneAPI**. Server mode
reads `OPENAI_COMPATIBLE_BASE_URL` and `OPENAI_COMPATIBLE_API_KEY`; BYOK mode
accepts the Base URL and key in memory and sends Chat Completions requests.

See [../../docs/HANDOFF.md](../../docs/HANDOFF.md) for load-bearing design
decisions and [../../docs/UI-SPEC.md](../../docs/UI-SPEC.md) for the design spec.
