# @supersolutions/super-chat-vue

Super Chat for Vue: a `<SuperChat>` component with the thread, the composer and every built-in card. Your own cards are Vue components. No React is installed or used.

```bash
npm install @supersolutions/super-chat-vue @supersolutions/super-chat-client @supersolutions/super-chat-core
```

Vue 3.5 or newer.

```ts
// client.ts. /api/agent is your own server; the model key stays there.
import { AgentClient } from "@supersolutions/super-chat-client";
import { createOpenAIProvider, createProxyTransport } from "@supersolutions/super-chat-core";

export const client = new AgentClient({
  provider: createOpenAIProvider({ transport: createProxyTransport({ url: "/api/agent" }) }),
  model: "gpt-5.2",
});
```

```vue
<script setup lang="ts">
import { SuperChat } from "@supersolutions/super-chat-vue";
import "@supersolutions/super-chat-vue/styles.css";
import { client } from "./client";
</script>

<template>
  <div style="height: 100dvh; display: flex; flex-direction: column">
    <SuperChat :client="client" :welcome="{ title: 'What should your agent do?', suggestions: ['What can you do?'] }" />
  </div>
</template>
```

The chat fills the element around it, so give that one a height. It draws in the browser only.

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

```vue
<!-- VendorQuote.vue -->
<script setup lang="ts">
import type { CardComponentProps } from "@supersolutions/super-chat-vue";

defineProps<CardComponentProps<{ vendor: string; price: number }>>();
</script>

<template>
  <div class="sc-card">
    <div class="sc-card__title">{{ spec.vendor }}: {{ spec.price }}</div>
    <button v-if="respond" type="button" class="sc-btn sc-btn--primary" @click="respond({ type: 'confirm' })">Accept</button>
  </div>
</template>
```

```vue
<SuperChat :client="client" :registry="cards" :cards="{ vendorQuote: VendorQuote }" />
```

A card component gets `spec`, `partial` (still streaming in), `theme` and, while it waits for the person, `respond`.

## Following the conversation

`useAgentState` gives a slice of the agent's state as a ref:

```ts
const count = useAgentState(client, (state) => state.messages.length);
```

## Options

| Name | What it does |
| --- | --- |
| `client` | The `AgentClient` it talks to |
| `cards` | Your own cards: one component per kind |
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
