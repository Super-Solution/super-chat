# Selecting words: Add to chat and Ask in side chat

Select a few words of an answer (or of your own message) and a small bar appears beside them:

```
        ┌──────────────┬────────────────────┐
        │ Add to chat  │ Ask in side chat   │
        └──────────────┴────────────────────┘
  Short version: ship it behind a flag, watch three numbers for a week, then …
```

- **Add to chat** puts the words above the composer as a chip. They go out with your next message, as
  part of what you said, and the message shows your own words with the chip above it.
- **Ask in side chat** opens a second, small conversation beside the main one with the words already
  attached. Nothing said there is added to the main thread. Select words inside it and press **Add to
  chat** to carry an answer back.

Both are on the keyboard too: Alt+Enter adds, Alt+Shift+Enter asks, Escape dismisses.

## Wire it

```tsx
import {
  ContextClipProvider, SelectionActions, SideChat, SideChatProvider, Thread, Composer,
} from "@supersolutions/super-chat-ui";

<AgentProvider client={client}>
  <ContextClipProvider>      {/* the chips above the composer */}
    <SideChatProvider>       {/* optional: without it "Ask in side chat" is not offered */}
      <Thread /> <Composer />
      <SelectionActions />   {/* the bar; mount it once */}
      <SideChat />           {/* put it in a column, a drawer or a tab of the panel */}
    </SideChatProvider>
  </ContextClipProvider>
</AgentProvider>
```

Every piece is optional. Without `ContextClipProvider` there is no "Add to chat"; without
`SideChatProvider` there is no "Ask in side chat"; with neither, `SelectionActions` draws nothing.

The bar reads the browser's own selection and never replaces it, so it needs no wiring in each message,
table or card. It is not offered inside the composer, inputs, or the document previewer (which has its
own quote bar). Put `data-sc-no-selection-actions` on anything else that should not offer it. By default
it watches `.sc-thread`; pass `area` for another selector.

## The side chat's client

By default the side chat runs on a copy of the main client's configuration (same provider, model and
tools) with a fresh thread that is not saved anywhere (`sideChatConfigFrom`). A host whose turns run on a
server passes `createClient` to say how:

```tsx
<SideChatProvider createClient={() => new AgentClient(serverRunConfig({ runner: sideRunner }))}>
```

`useSideChat()` gives `isOpen`, `openWith(clip)`, `open()`, `close()` and `restart()` for a host that
lays itself out around it.

## Clips

What rides with a message is a **clip** (`ContextClip` in `super-harness-core`): an `excerpt` (words
selected in the conversation) or `annotations` (comments pinned on a document in an editor, see Super
Editor's annotations). A clip is flattened into the message's own text for the model and kept
structurally on `message.metadata.contextClips`, which never reaches a provider; `stripClips` takes the
prefix off again so a bubble shows only what the user wrote. This is the same reasoning as document quotes
(`content/quotes.ts`) and the clips go first, so the two compose.

`useContextClips()` is the bus. A host with its own composer sends with `client.send(parts, { clips:
bus.take() })` and draws `<ClipChips />` where its chips go. A component that owns clips of its own (an
editor's annotations) hands them over with `bus.provide(key, { clips, remove, sent })`: removing a chip asks
the owner, and a send tells it the clips went out.
