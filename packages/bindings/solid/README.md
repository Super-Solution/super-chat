# @supersolutions/super-chat-solid

Super Chat for Solid: a `<SuperChat>` component with the thread, the composer and every built-in card, and components for the thread list, memory panel, side chat and the rest. Your own cards are Solid components. No React is installed or used.

```bash
npm install @supersolutions/super-chat-solid @supersolutions/super-chat-client @supersolutions/super-harness-core
```

Solid 2 (`solid-js` and `@solidjs/web`).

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

```tsx
import { SuperChat } from "@supersolutions/super-chat-solid";
import "@supersolutions/super-chat-solid/styles.css";
import { client } from "./client";

export function App() {
  return (
    <div style={{ height: "100dvh", display: "flex", "flex-direction": "column" }}>
      <SuperChat client={client} welcome={{ title: "What should your agent do?", suggestions: ["What can you do?"] }} />
    </div>
  );
}
```

The chat fills the element around it, so give that one a height. It draws in the browser only.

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

```tsx
import type { CardComponentProps } from "@supersolutions/super-chat-solid";

function VendorQuote(props: CardComponentProps<{ vendor: string; price: number }>) {
  return (
    <div class="sc-card">
      <div class="sc-card__title">
        {props.spec.vendor}: {props.spec.price}
      </div>
      <button type="button" class="sc-btn sc-btn--primary" disabled={!props.respond} onClick={() => props.respond?.({ type: "confirm" })}>
        Accept
      </button>
    </div>
  );
}

<SuperChat client={client} registry={cards} cards={{ vendorQuote: VendorQuote }} />;
```

A card component gets `spec`, `partial` (still streaming in), `theme` and, while it waits for the person, `respond`.

## Following the conversation

`useAgentState` gives a slice of the agent's state as a signal:

```ts
const count = useAgentState(client, (state) => state.messages.length); // count()
```

To draw a part of the screen yourself, these give the same things React's hooks do, as signals: `useThread`, `useComposer`, `useThreadList`, `useCards`, `useCardAction`, `useRun`, `useStreamingText`, `useBranches`, `useAttachments`, `useAction` and the rest.

```ts
const composer = useComposer(client); // composer().setValue("Hello"), composer().submit()
```

`Card` draws one card with no conversation around it, `CardCatalog` lists every card kind with its sample, and `RollingCount` is the number that rolls to its new value.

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
| `markdown`, `format`, `formatError`, `onAttachFile` | How text, numbers and errors are written, and your own file handling |
| `suggest`, `richInput`, `models`, `model`, `onModelChange`, `toolToggles`, `temporaryChat` | The composer's menu, chips, model picker and switches |
| `onFeedback`, `feedbackForm`, `actions`, `onOpenMemory` | Thumbs and their form, your own message actions, what a memory note opens |
| `selectionActions`, `sideChat`, `panel`, `clips`, `surfaces`, `cardSources` | Picked words, side chat, card panel, surfaces and data refresh |

## Plugin cards

Super Plot, Chart and Editor plugins work unchanged:

```ts
import { installChatPlugin, pluginCardRefHost } from "@supersolutions/super-chat-plugin/headless";

plugins.forEach((plugin) => installChatPlugin(cards, plugin, { tools }));
export const renderers = Object.assign({}, ...plugins.map((plugin) => plugin.mounts));
```

Pass `registry`, `renderers` and `cardRefHost` to the chat.

## The other screens

`ThreadList`, `MemoryPanel`, `ContextInspector`, `ChatPanel`, `SideChat`, `Surface`, `Toasts`, `Orb`, `Thinking`, `TodoList`, `PlanProgress`, `StreamingText` and `CodeBlock` are components too. Their props are the options of the matching mount in [`super-chat-web`](../web/README.md#the-other-screens). `cards` works on `SuperChat`, `ChatPanel`, `SideChat` and `Surface`.

```tsx
import { ChatPanel, SideChat, SuperChat, ThreadList, createChatPanel, createSideChat } from "@supersolutions/super-chat-solid";
import { client } from "./client";

const panel = createChatPanel({ tabs: true });
const side = createSideChat({ client });

export const App = () => (
  <>
    <ThreadList client={client} />
    <SuperChat client={client} panel={panel} sideChat={side} />
    <SideChat side={side} />
    <ChatPanel client={client} panel={panel} />
  </>
);
```

Give `ThreadList`'s client a `threadStore`.

Licensed Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
