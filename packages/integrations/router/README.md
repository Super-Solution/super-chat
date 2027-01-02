# @supersolutions/super-chat-router

The Super Router provider now lives with the engine, in
[`@supersolutions/super-harness-core/super-router`](https://github.com/Super-Solution/super-harness/tree/main/packages/core#a-super-router-you-run).
This package re-exports it, so `createSuperRouterGateway`, `createSuperRouterProvider` and
`createSuperRouterEmbedder` keep working. New code can import from Harness. A Harness server in Go or Rust, or one set
up by its config file, uses `provider.type: "super-router"`.

The provider carries text, tool declarations, streaming tool calls, tool results, usage, and images as `https:`
URLs or base64 PNG, JPEG, GIF and WebP. Files and audio are dropped with a warning. Tool calling needs a Super Router
data plane that supports it (TypeScript, Go and Rust do; Python does not). For an older server, set
`toolCalling: false`.

See [docs/PACKAGES.md](../../../docs/PACKAGES.md).
