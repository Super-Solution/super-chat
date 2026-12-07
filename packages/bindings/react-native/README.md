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
inserts a newline. The explicit Send button starts a run.

For streaming, supply a fetch function whose response exposes a readable body
through your AgentClient transport configuration. An Expo host can supply
`expo/fetch`. The binding imports only React Native and can be installed in a
bare host. Both host configurations still need runtime verification.

## Cards and text

Register a custom kind with `CardRegistryProvider`. Each entry combines the
existing wire validator with a native component. The host controls which card
implementations it installs. `CardHost` renders a localized notice and a
stable error code for unreadable or unavailable cards.

This draft includes native views for text, tables, comparisons, statistics,
timelines, progress, checklists, citations, document previews, email drafts,
diffs and trees. Choices, forms, confirmations and edit reviews answer through
the existing card action protocol. The thread and Markdown cards currently
present plain text. Hosts can supply rich thread text and attachment rendering.

## Parity work

- Native chart and media renderers, visual funnels and gauges, and rich
  document previews.
- Styled Markdown, citation links and card references, formatting and sorting
  controls, tool output presentation, adaptive thread-list layouts and menus.
- Keyboard and IME behavior, lifecycle and recovery, screen-reader support
  and long-thread performance on Android and iOS.

Licensed Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
