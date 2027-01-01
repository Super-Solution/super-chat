// `[words](ref:card?cite=2)` links on a phone. A card that answers for itself (a plugin's chart) gets the press; a
// citations card opens with the source marked; any other card opens as it is. A host with `onRef` decides instead.

import { createContext, useCallback, useMemo, useRef, useState } from "react";
import { Modal, Pressable, SafeAreaView, ScrollView, Text, View } from "react-native";
import { parseCardRef, type Card, type CardRefHost } from "@supersolutions/super-harness-core";
import { useAgentClient } from "@supersolutions/super-chat-react";
import { citedIndex, type Labels } from "@supersolutions/super-chat-ui-core";
import { CitedSource } from "./card-tools.js";
import { CardHost } from "./card.js";
import { useChatLayout, type ChatTheme } from "./theme.js";

/** How a card reports the handle that answers references to it. */
export const CardRefTargets = createContext<((cardId: string, handle: CardRefHost | null) => void) | undefined>(undefined);

type Shown = { card?: Card; index?: number; reason?: string };

export function useCardRefs(onRef: ((href: string) => void) | undefined) {
  const client = useAgentClient();
  const handles = useRef(new Map<string, CardRefHost>());
  const [shown, setShown] = useState<Shown>();
  const register = useCallback((cardId: string, handle: CardRefHost | null) => {
    if (handle) handles.current.set(cardId, handle);
    else handles.current.delete(cardId);
  }, []);
  const open = useCallback((href: string) => {
    const parsed = parseCardRef(href);
    if (!parsed.ok) return setShown({ reason: parsed.error });
    const { target, params } = parsed.ref;
    // Two cards with one id resolve to the newest, the one the sentence beside the link was written about.
    const card = [...client.store.get().cards].reverse().find((one) => (one.spec as { id?: string }).id === target);
    if (!card) return setShown({ reason: `no card "${target}" is in this conversation.` });
    const handle = handles.current.get(card.id);
    if (handle) {
      const result = handle.ref(parsed.ref, "activate");
      return result.ok ? undefined : setShown({ reason: result.reason });
    }
    const cite = params["cite"]?.[0];
    const items = card.spec.kind === "citations" ? (card.spec as { items?: readonly { id?: string }[] }).items ?? [] : undefined;
    const index = items && cite !== undefined ? citedIndex(items, cite) : undefined;
    setShown({ card, ...(index !== undefined && index >= 0 ? { index } : {}) });
  }, [client]);
  return useMemo(() => ({ press: onRef ?? open, register, shown, close: () => setShown(undefined) }), [onRef, open, register, shown]);
}

export function CardRefSheet({ shown, onClose, theme, locale, words }: {
  shown: Shown | undefined;
  onClose: () => void;
  theme: ChatTheme;
  locale?: string;
  words: Labels;
}) {
  const layout = useChatLayout();
  if (!shown) return null;
  const cited = shown.card && shown.index !== undefined ? { cardId: shown.card.id, index: shown.index } : undefined;
  return <Modal visible animationType="slide" onRequestClose={onClose}>
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.surface }}>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", paddingHorizontal: layout.gutter }}>
        <Pressable accessibilityRole="button" onPress={onClose} style={{ minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 8 }}>
          <Text style={{ color: theme.accent }}>{words.collapse}</Text>
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={{ padding: layout.gutter }}>
        {shown.card ? <CitedSource.Provider value={cited}><CardHost card={shown.card} theme={theme} locale={locale} /></CitedSource.Provider>
          : <Text accessibilityRole="alert" style={{ color: theme.muted }}>{shown.reason}</Text>}
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}
