# AGENTS.md

Orientation for coding agents working in this repository. Read [docs/HANDOFF.md](docs/HANDOFF.md) before
changing core behaviour; it records the load-bearing decisions and the bugs not to reintroduce.

## What this is

superchat: a frontend framework for agent services, published as the `@supersolutions/super-chat-*` packages
(Apache-2.0). It assembles contexts, skills and I/O into provider-correct requests (hand-rolled OpenAI,
Anthropic and Gemini adapters, no LLM SDK) and gives the agent cards to answer with. A pnpm monorepo; see
[README.md](README.md) for what it does and [docs/PACKAGES.md](docs/PACKAGES.md) for the packages.

## Layering

Packages depend only downward:

```
engine  <-  client / ui-core  <-  react  <-  ui
                                     react, ui  <-  react-native   (ui's platform-neutral mobile-agent entries)
engine  <-  router               engine, ui   <-  plugin
```

The engine is not here: it is `@supersolutions/super-harness-core` from [Super Harness](https://github.com/Super-Solution/super-harness), and the server
is `@supersolutions/super-harness-server`. Super Chat draws. A change to messages, tools, models or memory goes there. `router`, `plugin` and `react-native` also depend on
`@supersolutions/super-protocol` (from npm, pinned exactly, all at the same version). `pnpm check:architecture`
(`scripts/check-architecture.mjs`) enforces the table; a new public package must be given a layer there.

Folders: `packages/{client,ui-core}`, `packages/bindings/{react,react-ui,react-native}`,
`packages/integrations/{plugin,router}`, `apps/playground`, `apps/site`,
`examples/`, browser specs in `tests/`.

## The gate

Run `pnpm verify` before you call work done. It runs, in order:
`pnpm check:architecture` → `pnpm build` → `pnpm check:size` (bundle budgets per import) → `pnpm typecheck` →
`pnpm test` (vitest). Build before typecheck: the packages resolve each other through their built `dist`.

`pnpm test:rwd` runs the Playwright specs in `tests/` at four viewports. It needs a launchable Chromium
(see `playwright.config.ts`); it is not part of `pnpm verify`.
`pnpm test:visual` compares screenshots of key playground pages with the baselines in `tests/visual/`
(`pnpm test:visual:update` rewrites them; see `tests/visual/README.md`). Also outside `pnpm verify`.

## Rules that are easy to break

- **Publishing.** Never `npm publish` a package folder: it ships the literal `workspace:*` ranges and every
  install fails. Packages are packed with pnpm, which rewrites them, and released only through the manual
  **Publish npm packages** workflow ([docs/NPM-PUBLISHING.md](docs/NPM-PUBLISHING.md)). Do not publish or push
  from a working copy.
- **Cards register validator and renderer together.** A built-in kind is added to `BUILTIN_CARDS` (core) and
  `BUILTIN_RENDERERS` (ui); `registry-sync.test.ts` fails if one is missing. Define kinds with `defineCardKind`
  so the validator enforces the schema's types. `CardRendererProvider` warns in development about a registered
  kind with no renderer. Renderers are drawn with the `Card.*` primitives (`cards/Card.tsx`); a custom kind pairs
  its definition and view with `defineCardView` ([skill](skills/define-card/SKILL.md)).
- **Built-in card summaries stay domain-neutral.** A kind's `summary` is what the model reads when choosing;
  an industry noun there skews every agent built on the kit.
- **Presets are allowlists.** A new tool is invisible until a preset includes it; a skill grants relevance,
  never authority.
- **No key needed.** The playground (`pnpm dev`, http://localhost:3210) runs the real adapter, runtime, tools
  and context builder on a scripted transport (`apps/playground/src/agent/demo-transport.ts`). Do not call real
  model APIs from tests.
- **Slow drives.** Some checkouts live on slow disks: scope searches to a package and skip `node_modules`.

## Read next

- [docs/HANDOFF.md](docs/HANDOFF.md): decisions, known traps, open work.
- [docs/PACKAGES.md](docs/PACKAGES.md): layers and folders.
- [docs/guide/README.md](docs/guide/README.md): how to build with it, one page per subsystem.
- [CHANGELOG.md](CHANGELOG.md): what changed; unreleased work goes under `## Unreleased`.
