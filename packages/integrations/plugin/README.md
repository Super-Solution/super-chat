# @supersolutions/super-chat-plugin

Plugin host for super-chat. It connects a `ChatPlugin` from `@supersolutions/super-protocol` to the card registry,
the tool registry and the React renderer.

```ts
import { installChatPlugin, pluginRenderers } from "@supersolutions/super-chat-plugin";

const report = installChatPlugin(cards, plugin, { tools });
// report.tools, report.refusedTools, report.unsupportedSurfaces
// <CardRendererProvider renderers={{ ...BUILTIN_RENDERERS, ...pluginRenderers([plugin]) }}>
```

An invalid plugin, or a card kind or tool name that is already registered, throws and installs nothing. A mount
that throws is contained to its own card.

When a card fails to mount or update, the reader sees the card's `alt` text (and `title`) in its place, or a
one-line note when the spec has no `alt`. The error goes to `console.error`, or to your own handler:

```ts
pluginRenderers([plugin], { onCardError: (error, { kind, cardId }) => report(error, { kind, cardId }) });
```

## Without React

The package root draws plugin cards with React and `@supersolutions/super-chat-ui` (optional peer dependencies: a
React app lists both). `super-chat-web`, `-vue`, `-svelte`, `-solid` and `-element` draw a plugin's `mounts`
themselves, so there import the part that draws nothing:

```ts
import { installChatPlugin, pluginCardRefHost } from "@supersolutions/super-chat-plugin/headless";
```

## Tool authority

| Declared `authority` | Presets that offer the tool |
| --- | --- |
| `read` | `observer`, `draft`, `executor` |
| `draft` | `draft`, `executor` |
| `act` | `executor` |
| missing or unknown | none; listed in `refusedTools` |

A tool is also refused if the manifest does not declare it, or if its name or input schema is invalid. A tool with
`confirm: true` shows a confirm card before each run. If the user declines, or the host has no way to ask, the tool
does not run. Hosts need `onUserDecision` wired for these tools; `AgentClient` does this.

## The agent on a server

A Super Harness agent shows a plugin's cards with `pluginCardKinds(plugin)` (`cardKinds`, with the `cards` tool
group). The plugin's tools act on what the person has open: `pluginClientTools(plugin)` declares them
(`customTools` with `client: true`) and `runPluginTools(plugin)` runs them in the browser, as `clientTools` of
`createRunRunner`. See [Tools on the person's screen](../../../docs/guide/server-run.md#tools-on-the-persons-screen).

## Theme

`PluginCard` passes the page's colours and fonts to each card as `hostTheme`, and updates the card when the page
switches theme.

## Surfaces

This host renders `card` capabilities and offers `tool` capabilities. It does **not** render `panel` or `canvas`.
A plugin may declare them, nothing is shown for them, and `installChatPlugin` lists them in `unsupportedSurfaces`.
A plugin's card kinds can be composed into an agent-built interface: see [Surfaces](../../../docs/guide/surfaces.md).


See [docs/PACKAGES.md](../../../docs/PACKAGES.md).
