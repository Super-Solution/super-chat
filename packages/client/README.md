# @supersolutions/super-chat-client

The framework-agnostic client for [@supersolutions/super-harness-core](../core/README.md). One
`AgentClient` store per thread: it owns the state, drives `runAgent()`, and persists
threads and jobs. It has no UI framework dependency, so React, Vue, Svelte, React Native or a
plain script can all bind to the same client.

Part of the [superchat](../../README.md) monorepo.

## What's in here

- `client.ts` — `AgentClient`.
- `server-run.ts` — `serverRunConfig`, for a client whose turns run on a server and are followed
  through a `runner`. See [Run the agent on your server](../../docs/guide/server-run.md).
- `store.ts` — the subscribe/notify primitive that framework bindings select over.

Framework bindings live in their own packages, for example
[`@supersolutions/super-chat-react`](../bindings/react/README.md).

## Install

```bash
pnpm add @supersolutions/super-harness-core @supersolutions/super-chat-client
```

## Develop

```bash
pnpm --filter @supersolutions/super-chat-client build
pnpm --filter @supersolutions/super-chat-client typecheck
pnpm vitest run packages/client
```
