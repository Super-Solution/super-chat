// The memory screen: the facts an agent keeps across conversations, each editable and deletable, with "clear all",
// an undo for both kinds of delete and a memory extractor's suggestions. The rules are ui-core's `createMemoryManager`.

import { useMemo, useState, useSyncExternalStore } from "react";
import { FlatList, Pressable, Text, TextInput, View } from "react-native";
import type { MemoryStore, MemorySuggestionQueue } from "@supersolutions/super-harness-core";
import { createMemoryManager, memoryTime, type LabelsOverride, type MemoryManager } from "@supersolutions/super-chat-ui-core";
import { nativeLabels } from "./labels.js";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";

export type MemoryPanelProps = {
  /** The store to show, or a manager (`createMemoryManager`) shared with other readers. */
  store: MemoryStore | MemoryManager;
  vars?: Record<string, unknown>;
  /** A fact to mark, for example the one a note in the conversation was about (`Thread`'s `onOpenMemory`). */
  focusKey?: string;
  /** Draws a close button when given. */
  onClose?: () => void;
  /** A memory extractor's approval queue. */
  suggestions?: MemorySuggestionQueue;
  theme?: ChatTheme;
  locale?: string;
  strings?: LabelsOverride;
};

export function MemoryPanel({ store, vars, focusKey, onClose, suggestions: queue, theme, locale, strings }: MemoryPanelProps) {
  const manager = useMemo(() => ("subscribe" in store && "get" in store && "undo" in store ? (store as MemoryManager) : createMemoryManager(store as MemoryStore, { vars, suggestions: queue })),
    [store, vars, queue]);
  const { entries, status, failure, removed, suggestions } = useSyncExternalStore(manager.subscribe, manager.get, manager.get);
  const colors = useChatTheme(theme);
  const layout = useChatLayout();
  const words = useMemo(() => nativeLabels(locale, strings), [locale, strings]);
  const [editing, setEditing] = useState<{ key: string; draft: string }>();
  const button = (label: string, onPress: () => void, danger = false) => <Pressable accessibilityRole="button" onPress={onPress} hitSlop={8}
    style={{ minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: colors.border }}>
    <Text style={{ color: danger ? colors.danger : colors.text }}>{label}</Text>
  </Pressable>;

  return <View style={{ flex: 1, gap: 8, padding: layout.gutter, backgroundColor: colors.surface }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Text accessibilityRole="header" style={{ flex: 1, color: colors.text, fontSize: 18, fontWeight: "700" }}>{words.memory}</Text>
      {entries.some((entry) => entry.source !== "shared") ? button(words.memoryClearAll, () => void manager.clear(), true) : null}
      {onClose ? button(words.memoryClose, onClose) : null}
    </View>
    {failure ? <View accessibilityRole="alert" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Text style={{ color: colors.danger, flex: 1 }}>{words.memoryFailed(failure === "accept" ? "save" : failure)}</Text>
      {failure === "load" ? button(words.retry, () => void manager.refresh()) : null}
    </View> : null}
    {suggestions.length ? <View style={{ gap: 6, borderWidth: 1, borderColor: colors.accent, borderRadius: 10, padding: 10 }}>
      <Text style={{ color: colors.muted, fontSize: 13 }}>{words.memorySuggested}</Text>
      {suggestions.map((suggestion) => <View key={suggestion.id} style={{ gap: 4 }}>
        <Text style={{ color: colors.text }}>{suggestion.value}</Text>
        {suggestion.replaces ? <Text style={{ color: colors.muted, fontSize: 13 }}>{words.memoryReplaces(suggestion.replaces.value)}</Text> : null}
        <View style={{ flexDirection: "row", gap: 6 }}>
          {button(words.memoryAccept, () => void manager.acceptSuggestion(suggestion.id))}
          {button(words.memoryDismiss, () => manager.dismissSuggestion(suggestion.id))}
        </View>
      </View>)}
    </View> : null}
    <FlatList
      data={entries}
      keyExtractor={(entry) => entry.key}
      keyboardShouldPersistTaps="handled"
      ListEmptyComponent={status === "ready" ? <Text style={{ color: colors.muted }}>{words.memoryEmpty}</Text> : undefined}
      ItemSeparatorComponent={() => <View style={{ height: 6 }} />}
      renderItem={({ item }) => {
        const shared = item.source === "shared";
        const open = editing?.key === item.key ? editing : undefined;
        return <View style={{ gap: 6, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: item.key === focusKey ? colors.accent : colors.border }}>
          {open ? <TextInput autoFocus multiline value={open.draft} onChangeText={(draft) => setEditing({ key: item.key, draft })} accessibilityLabel={words.memoryEdit}
            style={{ color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 8 }} />
            : <Text selectable style={{ color: colors.text }}>{item.value}</Text>}
          <Text style={{ color: colors.muted, fontSize: 12 }}>
            {[item.updatedAt ? memoryTime(item.updatedAt, words) : "", item.source && item.source !== "model" ? words.memorySource(item.source) : ""].filter(Boolean).join(" · ")}
          </Text>
          {shared ? null : <View style={{ flexDirection: "row", gap: 6 }}>
            {open ? <>
              {button(words.memorySave, () => {
                if (!open.draft.trim()) return;
                setEditing(undefined);
                void manager.update(item.key, open.draft.trim());
              })}
              {button(words.cancel, () => setEditing(undefined))}
            </> : <>
              {button(words.memoryEdit, () => setEditing({ key: item.key, draft: item.value }))}
              {button(words.memoryDelete, () => void manager.remove(item.key), true)}
            </>}
          </View>}
        </View>;
      }}
    />
    {removed ? <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 10, borderRadius: 10, backgroundColor: colors.userMessage }}>
      <Text style={{ flex: 1, color: colors.text }}>{removed.kind === "all" ? words.memoryCleared(removed.entries.length) : words.memoryDeleted}</Text>
      {button(words.memoryUndo, () => void manager.undo())}
    </View> : null}
  </View>;
}
