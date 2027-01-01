// The card panel: cards the agent sends to the side (`placement: "panel"`) open over the chat in a sheet, and leave
// a line with a button in the conversation. Wrap the thread and the composer in `CardPanel`.

import { createContext, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import type { Card } from "@supersolutions/super-harness-core";
import { useAgentClient } from "@supersolutions/super-chat-react";
import { initialPanelState, panelReducer, type LabelsOverride } from "@supersolutions/super-chat-ui-core";
import { CardHost } from "./card.js";
import { nativeLabels } from "./labels.js";
import { NO_SELECT, useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";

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
    <Modal visible={Boolean(active)} transparent animationType="slide" onRequestClose={() => dispatch({ type: "close", tabs })}>
      <PanelSheet theme={colors} label={L.sheet} resize={L.resize} close={L.close} onClose={() => dispatch({ type: "close", tabs })}>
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
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: layout.gutter }} keyboardShouldPersistTaps="handled">
          {active ? <CardHost key={active.id} card={active} theme={colors} locale={locale} placement="panel" /> : null}
        </ScrollView>
      </PanelSheet>
    </Modal>
  </CardPanelContext.Provider>;
}

/** The sheet's height as a share of the screen: where it opens, how tall it goes, and under which it closes. */
export const SHEET = { open: 0.6, max: 0.94, min: 0.35, close: 0.24, step: 0.15 } as const;

/** Where a drag of the handle leaves the sheet: a new height, or `null` to close it. */
export function sheetAfterDrag(from: number, dragged: number, screen: number): number | null {
  const share = screen > 0 ? from - dragged / screen : from;
  if (share < SHEET.close) return null;
  return Math.min(SHEET.max, Math.max(SHEET.min, share));
}

/** A sheet from the bottom whose handle drags it taller or shorter, and away. */
function PanelSheet({ children, theme, label, resize, close, onClose }: { children: ReactNode; theme: ChatTheme; label: string; resize: string; close: string; onClose: () => void }) {
  const { height: screen } = useWindowDimensions();
  const { touchTarget } = useChatLayout();
  const [share, setShare] = useState<number>(SHEET.open);
  const latest = useRef({ share, screen, onClose });
  latest.current = { share, screen, onClose };
  const from = useRef<number>(SHEET.open);
  const settle = (dragged: number) => {
    const next = sheetAfterDrag(from.current, dragged, latest.current.screen);
    if (next === null) latest.current.onClose();
    else setShare(next);
  };
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      from.current = latest.current.share;
    },
    onPanResponderMove: (_event, gesture) => setShare(Math.min(SHEET.max, Math.max(SHEET.close, from.current - gesture.dy / latest.current.screen))),
    onPanResponderRelease: (_event, gesture) => settle(gesture.dy),
    // The system took the touch (a call, a system gesture): the sheet still lands somewhere allowed.
    onPanResponderTerminate: (_event, gesture) => settle(gesture.dy),
  })).current;
  return <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, justifyContent: "flex-end" }}>
    <Pressable accessibilityRole="button" accessibilityLabel={close} onPress={onClose} style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: "rgba(0,0,0,0.35)" }} />
    <View accessibilityLabel={label} accessibilityViewIsModal style={{ height: `${share * 100}%`, backgroundColor: theme.surface, borderTopLeftRadius: 16, borderTopRightRadius: 16, overflow: "hidden" }}>
      {/* A screen reader changes the height in steps. */}
      <View {...pan.panHandlers} accessible accessibilityRole="adjustable" accessibilityLabel={resize}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) => setShare((now) => Math.min(SHEET.max, Math.max(SHEET.min, now + (event.nativeEvent.actionName === "increment" ? SHEET.step : -SHEET.step))))}
        style={[{ height: Math.max(24, touchTarget / 2), alignItems: "center", justifyContent: "center" }, NO_SELECT]}>
        <View pointerEvents="none" style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: theme.border }} />
      </View>
      {children}
    </View>
  </KeyboardAvoidingView>;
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
