// Quoting part of an answer or a document. A phone has no way to read which words were selected inside drawn text, so
// the sentences are listed and the person picks the ones they mean.

import { createContext, useState } from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import { useChatLayout, type ChatTheme } from "./theme.js";

/** What the parts under a message can do with words picked from it. */
export type QuoteActions = { quote?: (text: string) => void; aside?: (text: string) => void; words: QuoteWords };
export type QuoteWords = { pick: string; addToChat: string; askInSideChat: string; cancel: string };

export const QuoteContext = createContext<QuoteActions | undefined>(undefined);

/** Markdown marks taken off, so a picked line reads as it was shown. */
export function plainLine(line: string): string {
  return line
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)/g, "")
    .trim();
}

export type Sentence = { text: string; line: number };

/** The sentences of a Markdown text, each with the line it came from. Fences and table rules are dropped. */
export function sentencesOf(markdown: string): Sentence[] {
  const found: Sentence[] = [];
  markdown.split("\n").forEach((raw, line) => {
    if (/^\s*(```|~~~|\|?\s*:?-{3,})/.test(raw)) return;
    const text = plainLine(raw);
    if (!text) return;
    // An end is 。！？!? with any closing quote after it, or a full stop followed by a space: not the one in 3.5.
    const ends = /[。！？!?]+[」』”"）)]*|\.["”)]*(?=\s)/g;
    let from = 0;
    for (const end of text.matchAll(ends)) {
      const to = end.index + end[0].length;
      found.push({ text: text.slice(from, to).trim(), line });
      from = to;
    }
    if (text.slice(from).trim()) found.push({ text: text.slice(from).trim(), line });
  });
  return found;
}

/** The picked sentences as one quote: neighbours run on, a gap shows as "…". */
export function quoteOf(sentences: readonly Sentence[], picked: ReadonlySet<number>): string {
  let out = "";
  let before = -2;
  sentences.forEach((sentence, index) => {
    if (!picked.has(index)) return;
    if (out) out += index !== before + 1 ? " … " : sentence.line !== sentences[before]!.line ? "\n" : /[。！？」』）]$/.test(out) ? "" : " ";
    out += sentence.text;
    before = index;
  });
  return out;
}

/** The sheet the sentences are picked in. */
export function QuotePicker({ text, actions, theme, onClose }: { text: string; actions: QuoteActions; theme: ChatTheme; onClose: () => void }) {
  const layout = useChatLayout();
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const sentences = sentencesOf(text);
  const toggle = (index: number) => setPicked((was) => {
    const next = new Set(was);
    if (!next.delete(index)) next.add(index);
    return next;
  });
  const button = (label: string, onPress: () => void, disabled = false) => <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={{ minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 12, opacity: disabled ? 0.5 : 1 }}>
    <Text style={{ color: theme.accent, fontWeight: "600" }}>{label}</Text>
  </Pressable>;
  const use = (act: (words: string) => void) => {
    act(quoteOf(sentences, picked));
    onClose();
  };
  return <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
    <View style={{ flex: 1, backgroundColor: theme.surface }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: layout.gutter }}>
        <Text accessibilityRole="header" style={{ flex: 1, color: theme.text, fontSize: 17, fontWeight: "700" }}>{actions.words.pick}</Text>
        {button(actions.words.cancel, onClose)}
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: layout.gutter, gap: 4 }}>
        {sentences.map((sentence, index) => <Pressable key={index} accessibilityRole="checkbox" accessibilityState={{ checked: picked.has(index) }} onPress={() => toggle(index)}
          style={{ minHeight: layout.touchTarget, justifyContent: "center", borderRadius: 8, borderWidth: 1, borderColor: picked.has(index) ? theme.accent : theme.surface, backgroundColor: picked.has(index) ? theme.userMessage : theme.surface, padding: 8 }}>
          <Text style={{ color: theme.text, fontSize: 16, lineHeight: 23 }}>{sentence.text}</Text>
        </Pressable>)}
      </ScrollView>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: layout.gutter, paddingVertical: 8, borderTopWidth: 1, borderColor: theme.border }}>
        {actions.aside ? button(actions.words.askInSideChat, () => use(actions.aside!), !picked.size) : null}
        {actions.quote ? button(actions.words.addToChat, () => use(actions.quote!), !picked.size) : null}
      </View>
    </View>
  </Modal>;
}
