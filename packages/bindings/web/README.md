# @supersolutions/super-chat-web

The Super Chat thread, composer and cards with no UI framework. `-element`, `-vue`, `-svelte` and `-solid` are built on it; use it directly for plain TypeScript or a framework without a package. It looks and behaves like the React views and shares their stylesheet.

```bash
npm install @supersolutions/super-chat-web @supersolutions/super-chat-client @supersolutions/super-chat-core
```

```ts
// client.ts. /api/agent is your own server; the model key stays there.
import { AgentClient } from "@supersolutions/super-chat-client";
import { createOpenAIProvider, createProxyTransport } from "@supersolutions/super-chat-core";

export const client = new AgentClient({
  provider: createOpenAIProvider({ transport: createProxyTransport({ url: "/api/agent" }) }),
  model: "gpt-5.2",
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
import { BUILTIN_CARDS, CardRegistry, defineCardKind } from "@supersolutions/super-chat-core";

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
| `markdown`, `format`, `formatError`, `onFeedback`, `onAttachFile` | How text, numbers and errors are written, thumbs, and your own file handling |

## Plugin cards

Super Plot, Chart and Editor plugins work unchanged:

```ts
import { installChatPlugin, pluginCardRefHost } from "@supersolutions/super-chat-plugin/headless";

plugins.forEach((plugin) => installChatPlugin(cards, plugin, { tools }));
export const renderers = Object.assign({}, ...plugins.map((plugin) => plugin.mounts));
```

Pass `registry`, `renderers` and `cardRefHost` to the chat.

## Not here yet

The thread list, memory panel, side chat, context inspector, `/` and `@` suggestions, the feedback form and card data refresh are only in the React views (`@supersolutions/super-chat-ui`).

Licensed Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
