// The card panel: cards the agent sends to the side (`placement: "panel"`) open over the chat in a sheet, and leave
// a line with a button in the conversation. Wrap the thread and the composer in `CardPanel`.

import { createContext, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, Text, View } from "react-native";
import type { Card } from "@supersolutions/super-chat-core";
import { useAgentClient } from "@supersolutions/super-chat-react";
import { initialPanelState, panelReducer, type LabelsOverride } from "@supersolutions/super-chat-ui-core";
import { CardHost } from "./card.js";
import { nativeLabels } from "./labels.js";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";

type Panel = { activeId: string | null; open: (card: Card) => void; line: { opened: string; open: string; showing: string; untitled: string } };

export const CardPanelContext = createContext<Panel | undefined>(undefined);

export type CardPanelProps = {
  children: ReactNode;
  /** Open a panel card as soon as it arrives in a running turn (default true). */
  autoOpen?: boolean | ((card: Card) => boolean);
  /** Keep several cards as tabs instead of showing one at a time. */
  tabs?: boolean;
  /** Called whenever the panel opens a card or closes. */
  onChange?: (card: Card | null) => void;
  theme?: ChatTheme;
  locale?: string;
  strings?: LabelsOverride;
};

export const cardTitle = (card: Card): string | undefined => {
  const title = (card.spec as { title?: unknown }).title;
  return typeof title === "string" && title.trim() ? title.trim() : undefined;
};

export function CardPanel({ children, autoOpen = true, tabs = false, onChange, theme, locale, strings }: CardPanelProps) {
  const client = useAgentClient();
  const colors = useChatTheme(theme);
  const layout = useChatLayout();
  const words = useMemo(() => nativeLabels(locale, strings), [locale, strings]);
  const L = words.panel;
  const [state, dispatch] = useReducer(panelReducer, null, initialPanelState);
  const [pinned, setPinned] = useState(false);
  const active = state.cards.find((card) => card.id === state.activeId) ?? null;
  const latest = useRef({ autoOpen, tabs, pinned });
  latest.current = { autoOpen, tabs, pinned };

  useEffect(() => {
    // Cards already in the conversation never open by themselves.
    const known = new Set(client.store.get().cards.map((card) => card.id));
    return client.store.subscribe(() => {
      const all = client.store.get().cards;
      const now = latest.current;
      let fresh: Card | undefined;
      const waiting: Card[] = [];
      for (const card of all) {
        if (known.has(card.id)) continue;
        known.add(card.id);
        if (card.placement !== "panel" || card.expired) continue;
        const allowed = typeof now.autoOpen === "function" ? now.autoOpen(card) : now.autoOpen;
        if (allowed && !(now.tabs && now.pinned)) fresh = card;
        else if (now.tabs) waiting.push(card);
      }
      if (fresh || waiting.length) dispatch({ type: "arrive", open: fresh, waiting, tabs: now.tabs });
      dispatch({ type: "refresh", latest: all });
    });
  }, [client]);

  const changed = useRef(state.activeId);
  useEffect(() => {
    if (changed.current === state.activeId) return;
    changed.current = state.activeId;
    onChange?.(active);
  }, [state.activeId]);

  const value = useMemo<Panel>(() => ({
    activeId: state.activeId,
    open: (card) => dispatch({ type: "open", card, tabs }),
    line: { opened: L.opened, open: L.open, showing: L.showing, untitled: L.untitled },
  }), [state.activeId, tabs, L]);
  const button = (label: string, onPress: () => void, name = label, on = false) => <Pressable accessibilityRole="button" accessibilityLabel={name} accessibilityState={{ selected: on }} onPress={onPress} hitSlop={8}
    style={{ minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 10 }}>
    <Text style={{ color: on ? colors.accent : colors.muted, fontWeight: on ? "700" : "400", opacity: label === "📌" && !on ? 0.4 : 1 }}>{label}</Text>
  </Pressable>;

  return <CardPanelContext.Provider value={value}>
    {children}
    <Modal visible={Boolean(active)} animationType="slide" presentationStyle="pageSheet" accessibilityLabel={L.sheet} onRequestClose={() => dispatch({ type: "close", tabs })}>
      <View style={{ flex: 1, backgroundColor: colors.surface }}>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: layout.gutter }}>
          <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, color: colors.text, fontSize: 17, fontWeight: "700" }}>{(active && cardTitle(active)) ?? L.untitled}</Text>
          {/* The labels are sentences, so the buttons draw a mark and keep the words for screen readers. */}
          {tabs ? button("📌", () => setPinned((was) => !was), pinned ? L.unpin : L.pin, pinned) : null}
          {button("✕", () => dispatch({ type: "close", tabs }), L.close)}
        </View>
        {tabs && state.cards.length > 1 ? <ScrollView horizontal accessibilityLabel={L.tabs} style={{ flexGrow: 0 }}>
          {state.cards.map((card) => {
            const title = cardTitle(card) ?? L.untitled;
            return <View key={card.id} style={{ flexDirection: "row", alignItems: "center", maxWidth: 220, borderBottomWidth: 2, borderColor: card.id === state.activeId ? colors.accent : colors.surface }}>
              {button(`${state.unseen.includes(card.id) ? "● " : ""}${title}`, () => dispatch({ type: "select", id: card.id }), state.unseen.includes(card.id) ? `${title} (${L.unseen})` : title, card.id === state.activeId)}
              {button("×", () => dispatch({ type: "closeTab", id: card.id }), L.closeTab(title))}
            </View>;
          })}
        </ScrollView> : null}
        <ScrollView contentContainerStyle={{ padding: layout.gutter }} keyboardShouldPersistTaps="handled">
          {active ? <CardHost key={active.id} card={active} theme={colors} locale={locale} placement="panel" /> : null}
        </ScrollView>
      </View>
    </Modal>
  </CardPanelContext.Provider>;
}

/** A panel card in the conversation: its title and a button that brings it back to the panel. */
export function PanelLine({ card, theme }: { card: Card; theme: ChatTheme }) {
  const panel = useContext(CardPanelContext)!;
  const layout = useChatLayout();
  const showing = panel.activeId === card.id;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderColor: theme.border, borderRadius: 10, padding: 10 }}>
    <View style={{ flex: 1 }}>
      <Text numberOfLines={1} style={{ color: theme.text, fontWeight: "600" }}>{cardTitle(card) ?? panel.line.untitled}</Text>
      <Text style={{ color: theme.muted, fontSize: 13 }}>{panel.line.opened}</Text>
    </View>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: showing }} disabled={showing} onPress={() => panel.open(card)}
      style={{ minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: theme.border, opacity: showing ? 0.5 : 1 }}>
      <Text style={{ color: theme.accent }}>{showing ? panel.line.showing : panel.line.open}</Text>
    </Pressable>
  </View>;
}
