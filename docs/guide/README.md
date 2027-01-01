# Guide

Task-oriented docs for [superchat](../../README.md). The root README says what the
framework *is*; these pages say how to build with it.

Package READMEs ([engine](https://github.com/Super-Solution/super-harness/tree/main/packages/core#readme), [react](../../packages/bindings/react/README.md),
[ui](../../packages/bindings/react-ui/README.md)) are module-level reference — what lives where.
This guide is the other axis: one page per subsystem, in the order you meet them.

## Reading order

| # | page | you'll have |
| --- | --- | --- |
| 1 | [Getting started](getting-started.md) | A working agent — proxy route, registries, first turn |
| 2 | [Context assembly](context.md) | A budgeted context you can read a trace out of |
| 3 | [Connecting Router, Chart and Editor](integrations.md) | An agent served through Super Router that uses Chart and Editor |
| 4 | [Surfaces](surfaces.md) | An agent that assembles working interfaces |
| 5 | [Run the agent on your server](server-run.md) | The same client and UI following a turn that runs on your server, durable across reloads and restarts |
| 6 | [Cards beside the chat](panel.md) | An agent that opens a chart or a document in a side panel |
| 7 | [Selecting words](selection.md) | "Add to chat" and "Ask in side chat" on selected text, and the clips that ride with a message |
| 8 | [Make the transcript yours](ui.md) | Your language, highlighter, starting prompts, ratings, citations and reading width |
| 9 | [Actions](actions.md) | One action definition used by the agent, your buttons, an HTTP route and an MCP server |
| 10 | [Custom cards](custom-cards.md) | A card kind of your own, defined, drawn with the card primitives and registered in one place; `layout`, cards that refresh from a tool (`source`), `CardCatalog` |
| 11 | [Thread list](threads.md) | A list of conversations with pin, rename, unread and statuses you define, on the thread store you already have |
| 12 | [Long runs](long-runs.md) | A run that cuts a silent model call, wraps up before its hard limit, hides the vendor's tool-call ids and hands long reading to a sub-agent |

Still being written: requests & transports, skills, tools, cards, React. Until
they land, the package READMEs ([engine](https://github.com/Super-Solution/super-harness/tree/main/packages/core#readme),
[react](../../packages/bindings/react/README.md), [ui](../../packages/bindings/react-ui/README.md)) and
the root [README](../../README.md) cover the same ground in less depth.

Every page is written against the real exported API. If a snippet drifts from the
code, the code wins — and that's a bug worth [reporting](https://github.com/Super-Solution/super-chat/issues).

## Run the examples

Most pages link to a **live panel** in the playground, which runs with **no API key**:

```bash
pnpm install && pnpm build && pnpm dev     # → http://localhost:3210
```

A scripted demo transport replaces the network while the real adapter, runtime,
tools and context builder do the actual work — so what you see is the framework,
not a mock of it.

## Also worth reading

- [HANDOFF.md](../HANDOFF.md) — load-bearing decisions and what will bite you. Read before changing core.
- [UI-SPEC.md](../UI-SPEC.md) — design tokens, breakpoints, theming, component spec for `packages/bindings/react-ui`.
