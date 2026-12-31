# Super Chat React Native

An in-progress native binding for iOS and Android. The binding uses the existing
AgentClient and its React selectors. Supply a client through `AgentProvider`
and render the thread and controlled composer where they belong in the app.
The app owns transport, persistence, navigation and safe-area insets.

```tsx
import { useState } from "react";
import { View } from "react-native";
import { AgentProvider, Composer, Thread } from "@supersolutions/super-chat-react-native";

function Conversation({ client }: { client: Parameters<typeof AgentProvider>[0]["client"] }) {
  const [draft, setDraft] = useState("");
  return <AgentProvider client={client}>
    <View style={{ flex: 1 }}>
      <Thread />
      <Composer value={draft} onChangeText={setDraft} />
    </View>
  </AgentProvider>;
}
```

React and React Native are peers. The Composer uses iOS keyboard padding and
expects the Android app to resize its window above the keyboard. A return key
inserts a newline. The explicit Send button starts a run. Supply
`onAddAttachment` to open the app's picker and stage the selected file through
`client.attach`. The composer shows staged attachments and supports sending them
on their own. Pass `ZH_TW_COMPOSER_LABELS` for Traditional Chinese controls.

For streaming, supply a fetch function whose response exposes a readable body
through your AgentClient transport configuration. An Expo host can supply
`expo/fetch`. Expo is an example-only dependency. Bare React Native hosts
supply their own streaming fetch and safe-area layout.

`Thread` virtualizes committed history separately from live output. Use
`renderToolOutput` to present additional tool result details. Loading
placeholders appear after 200 ms and keep their tool call position until output
arrives. The cursor and built-in media respect the system Reduce Motion setting.
To recover a detached server run, provide `recovery.shouldResume` to check for
a live turn. The native thread checks on return to the foreground and on Retry.
Use `recovery.subscribe` for connectivity or other host availability signals.
Return `false` once the server confirms the previous run can safely be rerun.
Reject the probe when availability is unknown. The runner owns reconnection and
replay of an active stream and provides a snapshot when following an existing run.

## Cards and text

Register a custom kind with `CardRegistryProvider`. Each entry combines the
existing wire validator with a native component that receives
`{ spec, context, registerRef? }`. The host controls which card implementations
it installs. `CardHost` renders a notice and a stable error code for
unreadable or unavailable cards. The draft renderer interface is structurally
compatible with the proposed Super Protocol `./chat-native` entry.
Pass `locale="zh-TW"` to the thread or card host to localize chart controls,
media placeholders and card notices.

The built-in views cover text, tables, comparisons, statistics, charts,
timelines, progress, checklists, citations, documents, email drafts, diffs,
trees, media, funnels and gauges, and the interfaces the agent composes
(`surface` cards). Choices, forms, confirmations and edit reviews answer through
the existing card action protocol.

Tables sort on a header press and fold after 30 rows. Tables, documents, code
and diffs have Share, and Copy where the host gives `onCopy` (on `Thread` or
`CardRegistryProvider`). An email draft is editable and opens in a mail app;
`CardRegistryProvider onSendEmail` adds a Send button. A `ref:` link opens the
card it names with the cited source marked, unless `Thread onRef` takes it.
Put `CardSourceProvider` above the cards to refresh the ones bound to a read
tool.

The chart view draws up to ten series and samples dense visual marks. Its
expandable data view gives access to exact readings with pagination. Media
cards preview supported inline raster images. Supply
`CardRegistryProvider renderMedia={...}` to handle approved remote images,
audio or video using the host's media policy.

## The rest of the chat

```tsx
import { useState } from "react";
import { Modal } from "react-native";
import {
  AgentProvider, CardPanel, Composer, SideChat, Thread, ThreadList, Toasts, createToasts,
} from "@supersolutions/super-chat-react-native";

const toasts = createToasts();

function Chat({ client }: { client: Parameters<typeof AgentProvider>[0]["client"] }) {
  const [draft, setDraft] = useState("");
  const [history, setHistory] = useState(false);
  const [aside, setAside] = useState<string>();
  return <AgentProvider client={client}>
    <CardPanel>
      <Thread
        onQuote={(text) => setDraft(`> ${text}\n\n`)}
        onAskAside={setAside}
        onCopy={() => toasts.push("Copied")}
      />
      <Composer value={draft} onChangeText={setDraft} />
    </CardPanel>
    <Modal visible={history} onRequestClose={() => setHistory(false)}>
      <ThreadList onOpen={() => setHistory(false)} />
    </Modal>
    <SideChat visible={aside !== undefined} quote={aside} onClose={() => setAside(undefined)} />
    <Toasts toasts={toasts} />
  </AgentProvider>;
}
```

`onCopy` receives the text; put it on the clipboard with the host's clipboard
module. Also exported: `MemoryPanel`, `ContextInspector`, `SurfaceView`,
`SurfaceProvider`, `Markdown`, `CodeBlock`, `StreamingText`, `Thinking`,
`TodoList`, `PlanProgress` and `Orb`. Pass `Thread` a `welcome`, `onFeedback`
and `feedbackForm` for the empty screen and ratings. `Composer` takes `models`,
`toolToggles` and `temporaryChat`, and suggests on `/` and `@`.

## Where the phone differs from the Web

- The card panel is a sheet from the bottom. Its handle drags it taller, shorter or away.
- A phone cannot report which words were selected in drawn text, so "Pick sentences"
  lists a message's (or a document card's) sentences to quote the ones you choose.
- The composer is a plain text box: the skills and tools a draft names are listed as
  chips above it.
- The orb draws the same variants, without the blur the Web adds to some of them.

Also here: `useComposer` for a composer of your own, `CardCatalog` for every card
kind with samples and a replay, and `Orb variant="C3"`.

- See the [QA record](../../../docs/qa/react-native-chat.md) for device and
  transport checks.

Licensed Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
