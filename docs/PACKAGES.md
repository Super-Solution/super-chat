# Packages and layers

Packages depend only downward. Install the layers you need.

| layer | package | depends on |
| --- | --- | --- |
| contract | `@supersolutions/super-protocol` | nothing |
| engine (Super Harness) | `@supersolutions/super-harness-core` | nothing |
| client / headless UI | `-client`, `-ui-core` | the engine |
| gateway binding | `-router` | engine, `super-protocol` |
| React | `-react` → `-ui` | `client`, engine, `ui-core` |
| React Native | `-react-native` | engine, `react`, platform-neutral `ui/mobile-agent` entries |
| no framework | `-web` | engine, `client`, `ui-core`, `super-protocol` |
| Vue, Svelte, Solid | `-vue`, `-svelte`, `-solid` | engine, `client`, `web` |
| web component | `-element` | engine, `client`, `web` |
| plugin host | `-plugin` | engine, `super-protocol`; `ui` and React only for its React views |

Licence boundary: every package here is Apache-2.0 and none may depend on a GPL/AGPL Super package
(super-editor, super-chart). Those plug in through `super-protocol`; `license-boundary.test.ts`
enforces it.

## Where the folders are

Folders group packages by what they are, so a new framework or language is one more folder, not a
new top-level concept. npm names do not change.

```
packages/
  client/ ui-core/     framework-free layers
  bindings/            one folder per UI framework
    react/             -react   (hooks)
    react-ui/          -ui      (card renderers and chat primitives)
    react-native/      -react-native (native thread, composer and card host)
    web/               -web     (thread, composer and cards with no framework)
    vue/ svelte/ solid/  -vue, -svelte, -solid (a component each, over -web)
    element/           -element (`<super-chat>` for plain HTML, Angular and any framework)
  integrations/        plug into something else
    plugin/            -plugin  (chat plugin host)
    router/            -router  (Super Router / InferenceGateway binding)
```

`-web` draws the thread, the composer and the cards into an element. It shares its logic (`ui-core`) and its
stylesheet with `-ui`, so the two look and behave alike; a new card kind or thread behaviour is added to both.
The Vue, Svelte and Solid packages add only what their framework needs: a component, your own cards as its
components, and its context. The thread list, memory panel, side chat and context inspector are there to add;
only the composable composer parts are React only.
`super-protocol` (the
shared contract, with its Go and Python ports and the language-neutral conformance data) now lives in
[Super-Solution/super-protocol](https://github.com/Super-Solution/super-protocol) and is installed from npm.
Backends are not here: the TypeScript, Go and Rust servers are in [Super Harness](https://github.com/Super-Solution/super-harness).

The React Native binding owns native presentation. Hosts supply safe areas,
attachment picking, media loading, and transport availability signals. Native
card renderers receive the same wire spec as Web. The shared renderer contract
is tracked in [Super Protocol #18](https://github.com/Super-Solution/super-protocol/pull/18).
See the [native binding readme](../packages/bindings/react-native/README.md)
and [device QA](qa/react-native-chat.md).

## Routing through Super Router (or any gateway)

```ts
import { createSuperRouterGateway, createSuperRouterProvider } from "@supersolutions/super-chat-router";

const provider = createSuperRouterProvider({
  gateway: createSuperRouterGateway({ baseUrl: "https://router.example.com", apiKey: process.env.SR_KEY! }),
  customerId: "cust_123",
});
// NormalizedRequest.model is the Super Router *service* id.
```

Any object implementing `InferenceGateway` from `super-protocol/router` works in place of the HTTP
gateway. The provider carries tool calls, tool results, usage and images; files and audio are dropped with a warning. See the [integration guide](guide/integrations.md).
Use a fixed `idempotencyKey` to make a retry safe; a repeated key returns the stored request
status without output (the router never stores completions), which the provider reports as an error.

## Installing a plugin

```ts
import { CardRegistry, BUILTIN_CARDS } from "@supersolutions/super-harness-core";
import { installChatPlugin, pluginRenderers } from "@supersolutions/super-chat-plugin";
import { CardRendererProvider } from "@supersolutions/super-chat-ui";

const registry = new CardRegistry(BUILTIN_CARDS);
installChatPlugin(registry, editorPlugin); // throws on an invalid plugin or a card-kind collision
// <CardRendererProvider renderers={pluginRenderers([editorPlugin])}> … </CardRendererProvider>
```

A plugin is a `ChatPlugin` (`super-protocol/chat`): a manifest, card kinds and framework-neutral
`CardMount` functions. The host never imports the plugin's package, only its object.
