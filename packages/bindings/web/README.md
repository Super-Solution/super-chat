# @supersolutions/super-chat-web

Super Chat's screens with no UI framework: the thread, composer and cards, the thread list, memory panel, side chat and the rest. `-element`, `-vue`, `-svelte` and `-solid` are built on it; use it directly for plain TypeScript or a framework without a package. It looks and behaves like the React views and shares their stylesheet.

```bash
npm install @supersolutions/super-chat-web @supersolutions/super-chat-client @supersolutions/super-harness-core
```

```ts
// client.ts. /api/agent is your own server; the model key stays there.
import { AgentClient } from "@supersolutions/super-chat-client";
import {
  BUILTIN_CARDS, CardRegistry, ContextBuilder, createBuiltinTools, createOpenAIProvider, createProxyTransport, SkillRegistry, ToolRegistry,
} from "@supersolutions/super-harness-core";

// What the model can draw, know and call. Add your own skills and tools here.
const skills = new SkillRegistry([]);
const tools = new ToolRegistry();
tools.registerAll(createBuiltinTools({ cards: new CardRegistry(BUILTIN_CARDS), skills }), ["observer"]);

export const client = new AgentClient({
  provider: createOpenAIProvider({ transport: createProxyTransport({ url: "/api/agent" }) }),
  model: "gpt-5.2",
  contextBuilder: new ContextBuilder({
    skills, contextWindow: 128_000, maxOutputTokens: 4_000, keepRecent: 8, identity: "You are a helpful assistant.",
  }),
  tools,
  toolResolution: { presets: ["observer"] },
});
```

```ts
import { mountSuperChat } from "@supersolutions/super-chat-web";
import "@supersolutions/super-chat-web/styles.css";
import { client } from "./client";

const chat = mountSuperChat(document.querySelector<HTMLElement>("#chat")!, {
  client,
  welcome: { title: "What should your agent do?", suggestions: ["What can you do?"] },
});

chat.update({ placeholder: "Ask anything" }); // change any option later
chat.destroy(); // empties the element; the client and its conversation stay
```

The chat fills the element around it, so give that one a height. To follow the conversation, subscribe to `client.store`.

## Your own cards

Name the kind once, so the agent can produce it and the client validates it:

```ts
import { BUILTIN_CARDS, CardRegistry, defineCardKind } from "@supersolutions/super-harness-core";

export const vendorQuote = defineCardKind({
  kind: "vendorQuote",
  summary: "One vendor's offer with its price, for the user to accept.",
  schema: { type: "object", required: ["vendor", "price"], properties: { vendor: { type: "string" }, price: { type: "number" } } },
  interactive: true, // the run waits for the answer
});
export const cards = new CardRegistry([...BUILTIN_CARDS, vendorQuote]);
// new AgentClient({ ..., cards })
```

A card draws into an element it is given (`CardMount`, the same shape a plugin's mount has):

```ts
import type { CardMount } from "@supersolutions/super-chat-web";

const quote: CardMount = (element, spec, { respond }) => {
  const { vendor, price } = spec as { vendor: string; price: number };
  element.textContent = `${vendor}: ${price}`;
  const accept = element.appendChild(document.createElement("button"));
  accept.textContent = "Accept";
  accept.disabled = !respond;
  accept.onclick = () => respond?.({ type: "confirm" });
  return { update: () => {}, destroy: () => element.replaceChildren() };
};

mountSuperChat(host, { client, registry: cards, renderers: { vendorQuote: quote } });
```

## Options

| Name | What it does |
| --- | --- |
| `client` | The `AgentClient` it talks to |
| `renderers` | Cards that are not components, by kind (`CardMount`), for example a plugin's `mounts`. Built-in cards need nothing |
| `registry` | Card kinds and validators, for kinds of your own |
| `cardRefHost` | Makes `[words](ref:…)` links point at their card |
| `welcome` | `{ title, text, suggestions }` for the empty conversation |
| `labels` | UI strings, any subset, for example `zhTW` |
| `placeholder`, `accept`, `maxFileBytes`, `maxInputTokens` | The composer |
| `resume` | Reopens the conversation saved last. Needs a `threadStore` on the client |
| `markdown`, `format`, `formatError`, `onAttachFile` | How text, numbers and errors are written, and your own file handling |
| `suggest` | The `/` and `@` menu over skills and tools. On unless `false` |
| `richInput` | A composer with chips inside the text |
| `models`, `model`, `onModelChange`, `toolToggles`, `temporaryChat` | A model picker, tool switches and the temporary chat switch |
| `onFeedback`, `feedbackForm`, `actions`, `onOpenMemory` | Thumbs and the form behind them, your own message actions, and what a memory note opens |
| `selectionActions` | The bar over picked words ("Add to chat", "Ask in side chat"). On unless `false` |
| `sideChat`, `panel`, `clips` | A side chat, a card panel, and passages waiting to go with the next message |
| `surfaces`, `cardSources` | Your surface components and placement; refresh for cards with a data source |

## Plugin cards

Super Plot, Chart and Editor plugins work unchanged:

```ts
import { installChatPlugin, pluginCardRefHost } from "@supersolutions/super-chat-plugin/headless";

plugins.forEach((plugin) => installChatPlugin(cards, plugin, { tools }));
export const renderers = Object.assign({}, ...plugins.map((plugin) => plugin.mounts));
```

Pass `registry`, `renderers` and `cardRefHost` to the chat.

## The other screens

Each is a mount with the same shape: `mountX(element, options)` returns `{ update, destroy }`.

| Mount | What it is | Options |
| --- | --- | --- |
| `mountThreadList` | Saved conversations: search, groups, statuses, rename, pin, delete | `{ client }`, or `{ threads, activeId, onOpen, … }` |
| `mountMemoryPanel` | What the agent remembers, with edit and undo | `{ store }` |
| `mountContextInspector` | What went into the last request | `{ client }` |
| `mountChatPanel` | Cards held beside the conversation | `{ client, panel: createChatPanel() }` |
| `mountSideChat` | A second conversation about a piece of the first | `{ side: createSideChat({ client }) }` |
| `mountSurface` | One interface the agent composed, outside the chat | `{ client, surfaceId }` |
| `mountToasts` | Short notices and the offline banner | `{ toasts: createToasts() }` |
| `mountOrb`, `mountThinking`, `mountTodoList`, `mountPlanProgress`, `mountStreamingText`, `mountCodeBlock` | The agent widgets on their own | as in the React components |

```ts
import { createChatPanel, createSideChat, mountChatPanel, mountSideChat, mountSuperChat, mountThreadList } from "@supersolutions/super-chat-web";

const panel = createChatPanel({ tabs: true });
const side = createSideChat({ client });
mountThreadList(sidebar, { client }); // needs a threadStore on the client
mountSuperChat(main, { client, panel, sideChat: side });
mountSideChat(aside, { side });
mountChatPanel(aside2, { client, panel });
```

Your own surface components are functions that draw into an element:

```ts
mountSuperChat(main, { client, surfaces: { catalogue, components: { Signature: signaturePart } } });
```

## One card, the catalogue and your own layout

```ts
import { mountCard, mountCardCatalog, mountSuperChat } from "@supersolutions/super-chat-web";

mountCard(box, { spec, respond: (action) => console.log(action) }); // one card, no conversation
mountCardCatalog(page, {}); // every card kind with its sample, for your developers
mountSuperChat(main, { client, composerIn: footer }); // the composer drawn in another element; `false` draws none
```

The thread also takes `empty`, your own node for a conversation with nothing in it, and `mountRollingCount` is the number that rolls to its new value.

## Your own screen

To draw everything yourself, read the conversation as small state objects, each with `get()` and `subscribe()`: `threadState`, `composerState`, `threadListState`, `cardsState`, `cardActionState`, `runState`, `streamingTextState`, `branchState`, `attachmentsState`, `actionState` and the rest. They are what React's hooks are, without a framework. `composerState` is the whole composer: its text, attachments, `/` and `@` suggestions and `submit()`.

```ts
import { composerState, threadState } from "@supersolutions/super-chat-web";

const thread = threadState(client);
thread.subscribe(() => draw(thread.get().messages));
const composer = composerState(client);
composer.get().setValue("Hello");
composer.get().submit();
```

## Only in React

The composable composer parts (`ComposerRoot` and friends) stay in `@supersolutions/super-chat-ui`. Here the composer is one piece with options, or your own over `composerState`.

Licensed Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
