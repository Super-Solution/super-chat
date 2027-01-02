# @supersolutions/super-chat-element

`<super-chat>`: the Super Chat thread and composer as a web component, for plain HTML, Angular or any framework. No UI framework is inside and none is installed with it. Vue, Svelte and Solid also have packages of their own (`@supersolutions/super-chat-vue`, `-svelte`, `-solid`), where your own cards are components of that framework.

```bash
npm install @supersolutions/super-chat-element @supersolutions/super-chat-client @supersolutions/super-harness-core
```

```ts
import { AgentClient } from "@supersolutions/super-chat-client";
import {
  BUILTIN_CARDS, CardRegistry, ContextBuilder, createBuiltinTools, createOpenAIProvider, createProxyTransport, SkillRegistry, ToolRegistry,
} from "@supersolutions/super-harness-core";
import { defineSuperChat } from "@supersolutions/super-chat-element";
import "@supersolutions/super-chat-element/styles.css";

defineSuperChat();

// What the model can draw, know and call. Add your own skills and tools here.
const skills = new SkillRegistry([]);
const tools = new ToolRegistry();
tools.registerAll(createBuiltinTools({ cards: new CardRegistry(BUILTIN_CARDS), skills }), ["observer"]);

const client = new AgentClient({
  provider: createOpenAIProvider({ transport: createProxyTransport({ url: "/api/agent" }) }),
  model: "gpt-5.2",
  contextBuilder: new ContextBuilder({
    skills, contextWindow: 128_000, maxOutputTokens: 4_000, keepRecent: 8, identity: "You are a helpful assistant.",
  }),
  tools,
  toolResolution: { presets: ["observer"] },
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
| `renderers` | property | Custom card kinds, by kind (`CardMount`). Built-in cards need nothing |
| `registry` | property | Card kinds and validators, for cards of your own |
| `cardRefHost` | property | Makes `[words](ref:…)` links point at their card |
| `welcome` | property | `{ title, text, suggestions }` for the empty conversation |
| `labels` | property | UI strings, any subset, for example `zhTW` |
| `options` | property | Every other chat option: `models`, `toolToggles`, `richInput`, `onFeedback`, `panel`, `sideChat`, `clips`, `surfaces`, `cardSources`, `temporaryChat` |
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
import { installChatPlugin, pluginCardRefHost } from "@supersolutions/super-chat-plugin/headless";

plugins.forEach((plugin) => installChatPlugin(cards, plugin, { tools }));
chat.registry = cards;
chat.renderers = Object.assign({}, ...plugins.map((plugin) => plugin.mounts));
chat.cardRefHost = pluginCardRefHost;
```

## The other elements

Each draws when its `options` property is set, and takes the same options as the mount of the same name in `@supersolutions/super-chat-web`. `defineSuperElements()` registers all of them, `<super-chat>` included.

| Element | Define with | `options` |
| --- | --- | --- |
| `<super-thread-list>` | `defineSuperThreadList()` | `{ client }`, or `{ threads, activeId, onOpen, … }` |
| `<super-memory-panel>` | `defineSuperMemoryPanel()` | `{ store }` |
| `<super-context-inspector>` | `defineSuperContextInspector()` | `{ client }` |
| `<super-chat-panel>` | `defineSuperChatPanel()` | `{ client, panel: createChatPanel() }` |
| `<super-side-chat>` | `defineSuperSideChat()` | `{ side: createSideChat({ client }) }` |
| `<super-card>` | `defineSuperCard()` | `{ spec }` or `{ card }`, and `respond` for a card that asks something |
| `<super-card-catalog>` | `defineSuperCardCatalog()` | `{}`: every card kind with its sample, for your developers |

```ts
import { createSideChat, defineSuperElements } from "@supersolutions/super-chat-element";

defineSuperElements();
const side = createSideChat({ client });
document.querySelector("super-thread-list")!.options = { client };
document.querySelector("super-side-chat")!.options = { side };
document.querySelector("super-chat")!.options = { sideChat: side };
```

Licensed Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
