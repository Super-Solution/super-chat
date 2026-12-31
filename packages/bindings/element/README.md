# @supersolutions/super-chat-element

`<super-chat>`: the Super Chat thread and composer as a web component, for Vue, Svelte, Solid, Angular or plain HTML. React apps use `@supersolutions/super-chat-ui` directly.

The element renders the React views inside itself, so it does everything they do, and `react` and `react-dom` are installed with it. Your own code stays in your framework.

```bash
npm install @supersolutions/super-chat-element react react-dom
```

```ts
import { AgentClient } from "@supersolutions/super-chat-client";
import { createOpenAIProvider, createProxyTransport } from "@supersolutions/super-chat-core";
import { defineSuperChat } from "@supersolutions/super-chat-element";
import "@supersolutions/super-chat-element/styles.css";

defineSuperChat();

const client = new AgentClient({
  provider: createOpenAIProvider({ transport: createProxyTransport({ url: "/api/agent" }) }),
  model: "gpt-5.2",
});

const chat = document.querySelector("super-chat")!;
chat.client = client;
chat.welcome = { title: "What should your agent do?", suggestions: ["What can you do?"] };
```

```html
<super-chat placeholder="Message your agent"></super-chat>
```

The element fills its parent's height, so give the parent one.

## Attributes, properties, method

| Name | Kind | What it does |
| --- | --- | --- |
| `placeholder` | attribute | Text in the empty composer |
| `resume` | attribute | Reopens the conversation saved last. Needs a `threadStore` on the client |
| `client` | property | The `AgentClient` it talks to. Nothing is drawn until it is set |
| `renderers` | property | Card views. Default: the built-in cards |
| `cardRefHost` | property | Makes `[words](ref:…)` links point at their card |
| `welcome` | property | `{ title, text, suggestions }` for the empty conversation |
| `labels` | property | UI strings, any subset, for example `zhTW` |
| `newChat()` | method | Starts an empty conversation; saved ones are kept |

To follow the conversation (a message count, a "New chat" button), subscribe to `client.store`.

## In a framework

| Framework | Passing a property |
| --- | --- |
| Vue | `<super-chat :client.prop="client" />`, with `compilerOptions.isCustomElement: (tag) => tag === "super-chat"` |
| Svelte | `<super-chat {client}></super-chat>` |
| Solid | `<super-chat prop:client={client} />` |
| Plain HTML | `element.client = client` |

## Plugin cards

Super Plot, Chart and Editor plugins work unchanged:

```ts
import { installChatPlugin, pluginCardRefHost, pluginRenderers } from "@supersolutions/super-chat-plugin";
import { BUILTIN_RENDERERS } from "@supersolutions/super-chat-ui";

plugins.forEach((plugin) => installChatPlugin(cards, plugin, { tools }));
chat.renderers = { ...BUILTIN_RENDERERS, ...pluginRenderers(plugins) };
chat.cardRefHost = pluginCardRefHost;
```

Licensed Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
