// What the side panel holds, as one pure function: which cards it keeps, which is showing, which arrived unseen.
// Every binding runs it; it is a separate file because the rules (what a close does to the tabs,
// who takes over when the active tab is closed) are the part worth testing without a DOM.

import type { Card } from "@supersolutions/super-harness-core";

export type PanelState = {
  cards: Card[];
  activeId: string | null;
  unseen: string[];
};

export type PanelAction =
  /** Show a card. With `tabs` it joins the others (or replaces the one with its id); without, it is the only card. */
  | { type: "open"; card: Card; tabs: boolean }
  /** Close the panel. Tabs stay; without `tabs` the card goes too. */
  | { type: "close"; tabs: boolean }
  | { type: "select"; id: string }
  | { type: "closeTab"; id: string }
  /** Cards that arrived by themselves: `open` takes the active slot, `waiting` joins the tabs marked unseen. */
  | { type: "arrive"; open?: Card; waiting: readonly Card[]; tabs: boolean }
  /** The same cards as the client holds them now: a card revised in place keeps its slot with its new content. */
  | { type: "refresh"; latest: readonly Card[] };

export const initialPanelState = (card: Card | null): PanelState => ({ cards: card ? [card] : [], activeId: card?.id ?? null, unseen: [] });

const without = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : (list as string[]));
const put = (cards: Card[], card: Card) => (cards.some((c) => c.id === card.id) ? cards.map((c) => (c.id === card.id ? card : c)) : [...cards, card]);

export function panelReducer(state: PanelState, action: PanelAction): PanelState {
  switch (action.type) {
    case "open":
      return { cards: action.tabs ? put(state.cards, action.card) : [action.card], activeId: action.card.id, unseen: without(state.unseen, action.card.id) };
    case "close":
      return { cards: action.tabs ? state.cards : [], activeId: null, unseen: state.unseen };
    case "select":
      return state.cards.some((c) => c.id === action.id) ? { ...state, activeId: action.id, unseen: without(state.unseen, action.id) } : state;
    case "closeTab": {
      const at = state.cards.findIndex((c) => c.id === action.id);
      if (at === -1) return state;
      const cards = state.cards.filter((c) => c.id !== action.id);
      // The tab to its right takes over, else the one to its left; with none left the panel closes.
      const next = state.activeId === action.id ? (cards[at] ?? cards[at - 1] ?? null)?.id ?? null : state.activeId;
      return { cards, activeId: next, unseen: without(state.unseen, action.id) };
    }
    case "arrive": {
      let next = state;
      for (const card of action.waiting) {
        if (next.cards.some((c) => c.id === card.id)) continue;
        next = { ...next, cards: [...next.cards, card], unseen: [...next.unseen, card.id] };
      }
      return action.open ? panelReducer(next, { type: "open", card: action.open, tabs: action.tabs }) : next;
    }
    case "refresh": {
      let changed = false;
      const cards = state.cards.map((c) => {
        const latest = action.latest.find((x) => x.id === c.id);
        if (latest && latest !== c) {
          changed = true;
          return latest;
        }
        return c;
      });
      return changed ? { ...state, cards } : state;
    }
  }
}

/** The narrowest, widest and default width of the panel, in percent of its container. */
export const CHAT_PANEL_MIN_WIDTH = 25;
export const CHAT_PANEL_MAX_WIDTH = 70;
export const CHAT_PANEL_DEFAULT_WIDTH = 40;

/** A width the panel may have: a finite number held between the narrowest and the widest; anything else is the default. */
export function clampChatPanelWidth(value: unknown): number {
  const n = typeof value === "string" ? (value.trim() === "" ? NaN : Number(value)) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return CHAT_PANEL_DEFAULT_WIDTH;
  return Math.min(CHAT_PANEL_MAX_WIDTH, Math.max(CHAT_PANEL_MIN_WIDTH, Math.round(n * 10) / 10));
}
