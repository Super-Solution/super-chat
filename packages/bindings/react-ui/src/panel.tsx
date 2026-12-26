"use client";

// The side panel: a card shown beside the conversation instead of inside it.
//
// A card asks for it with `placement: "panel"` (the agent through `visualize`, or a tool on its
// result). The panel is state plus one component; where it sits is the host's layout:
//
//   <ChatPanelProvider>
//     <Thread />                 a panel card leaves a short line here that reopens it
//     <ChatPanel />              put it in a column, a drawer or a sheet
//   </ChatPanelProvider>
//
// The same renderer draws the card in the panel as in the chat, told `placement: "panel"`, so a
// plugin card (a chart, a document) can show its full tool there. Without a provider a panel card
// is drawn inline as before: a host with no panel loses nothing.

import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Card } from "@supersolutions/super-chat-core";
import { useOptionalAgentClient } from "@supersolutions/super-chat-react";
// Used only while rendering, so the two modules may import each other.
import { useKeyboardViewport } from "./keyboard-viewport.js";
import { CardRenderer } from "./renderer-registry.js";
import { useLabels, type ChatPanelLabels } from "./labels.js";
import { initialPanelState, panelReducer } from "./panel-state.js";

export type { ChatPanelLabels };

export type ChatPanelState = {
  /** The card in the panel, or `null` when it is closed. */
  card: Card | null;
  /** The cards kept as tabs, in the order they were opened. Without `tabs` it is just `[card]`, or empty. */
  cards: readonly Card[];
  /** Whether the provider keeps several cards as tabs (its `tabs` prop). */
  tabs: boolean;
  /** Show a card: with `tabs` it joins the tabs (or replaces the one with its id) and becomes the active one. */
  open(card: Card): void;
  /** Close the panel. With `tabs` the tabs stay, so `select` brings the panel back. */
  close(): void;
  /** With `tabs`: make a tab the active one, opening the panel if it was closed. */
  select(id: string): void;
  /** With `tabs`: remove a tab. The one next to it takes over; with none left the panel closes. */
  closeTab(id: string): void;
  /** While pinned, a card that arrives by itself waits as a tab with a mark instead of replacing what is being read. */
  pinned: boolean;
  setPinned(on: boolean): void;
  /** Tabs that arrived while pinned (or when `autoOpen` said no) and have not been looked at. */
  unseen: ReadonlySet<string>;
  /** The panel's width as a percentage of its container, between `CHAT_PANEL_MIN_WIDTH` and `CHAT_PANEL_MAX_WIDTH`. */
  width: number;
  setWidth(percent: number): void;
  /** Keep the width (and the pin) in `storageKey`, when the provider has one. Call it when a drag ends. */
  saveWidth(): void;
  labels: ChatPanelLabels;
};

const ChatPanelContext = /* @__PURE__ */ createContext<ChatPanelState | null>(null);

/** The panel, inside a `ChatPanelProvider`. Throws outside one. */
export function useChatPanel(): ChatPanelState {
  const panel = useContext(ChatPanelContext);
  if (!panel) throw new Error("useChatPanel must be used inside <ChatPanelProvider>.");
  return panel;
}

/** The panel, or `null` when the host has none. */
export function useOptionalChatPanel(): ChatPanelState | null {
  return useContext(ChatPanelContext);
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

export type ChatPanelProviderProps = {
  children: ReactNode;
  /** The card the panel starts with, for a host that restores its layout (default none). */
  initialCard?: Card | null;
  /**
   * Open a panel card as soon as it arrives in a running turn (default true). Needs an
   * `AgentProvider`; a host that runs turns elsewhere calls `open(card)` itself. Cards already in
   * a thread when it is shown never open by themselves. A function decides per card, for a host
   * that does not want it on a phone, where the panel would cover the answer being written; with
   * `tabs`, a card it refuses waits as a tab with a mark.
   */
  autoOpen?: boolean | ((card: Card) => boolean);
  /**
   * Keep several cards as tabs instead of showing one at a time (default false: a new panel card
   * replaces the one in the panel, as before). Turns on `select`, `closeTab`, `pinned` and the tab
   * strip in `ChatPanel`.
   */
  tabs?: boolean;
  /** Keep the width and the pin in `localStorage` under this key (`<key>:width`, `<key>:pinned`). Default: not kept. */
  storageKey?: string;
  /** Called whenever the panel opens a card or closes, for a host that lays itself out around it. */
  onChange?: (card: Card | null) => void;
  /** Any subset of the panel's words; the rest stay English. */
  labels?: Partial<ChatPanelLabels>;
};

const isPanelCard = (card: Card) => card.placement === "panel" && !card.expired;

function readStored(key: string | undefined, name: string): string | null {
  if (!key) return null;
  try {
    return localStorage.getItem(`${key}:${name}`);
  } catch {
    return null;
  }
}
function writeStored(key: string | undefined, name: string, value: string): void {
  if (!key) return;
  try {
    localStorage.setItem(`${key}:${name}`, value);
  } catch {
    /* a preference that is not kept is asked again next time */
  }
}

export function ChatPanelProvider({ children, initialCard = null, autoOpen = true, tabs = false, storageKey, onChange, labels }: ChatPanelProviderProps) {
  const [state, dispatch] = useReducer(panelReducer, initialCard, initialPanelState);
  const { cards, activeId, unseen: unseenIds } = state;
  // The first render is always the default, so a server render and the first client render agree; what this browser
  // kept is read right after mount.
  const [pinned, setPinnedState] = useState(false);
  const [width, setWidthState] = useState(CHAT_PANEL_DEFAULT_WIDTH);
  useEffect(() => {
    if (!storageKey) return;
    setPinnedState(readStored(storageKey, "pinned") === "1");
    setWidthState(clampChatPanelWidth(readStored(storageKey, "width")));
  }, [storageKey]);
  const current = useRef({ pinned, autoOpen, tabs, width });
  current.current = { pinned, autoOpen, tabs, width };
  const card = useMemo(() => cards.find((c) => c.id === activeId) ?? null, [cards, activeId]);
  const unseen = useMemo<ReadonlySet<string>>(() => new Set(unseenIds), [unseenIds]);

  // The host hears about every change of the card in the panel, not about a card revised in place.
  const changed = useRef(onChange);
  changed.current = onChange;
  const reported = useRef(initialCard?.id ?? null);
  useEffect(() => {
    if (reported.current === activeId) return;
    reported.current = activeId;
    changed.current?.(card);
  }, [activeId, card]);

  const open = useCallback((next: Card) => dispatch({ type: "open", card: next, tabs: current.current.tabs }), []);
  const close = useCallback(() => dispatch({ type: "close", tabs: current.current.tabs }), []);
  const select = useCallback((id: string) => dispatch({ type: "select", id }), []);
  const closeTab = useCallback((id: string) => dispatch({ type: "closeTab", id }), []);
  const setPinned = useCallback(
    (on: boolean) => {
      setPinnedState(on);
      writeStored(storageKey, "pinned", on ? "1" : "0");
    },
    [storageKey],
  );
  const setWidth = useCallback((percent: number) => setWidthState(clampChatPanelWidth(percent)), []);
  const saveWidth = useCallback(() => writeStored(storageKey, "width", String(current.current.width)), [storageKey]);

  // A card that arrives in a running turn opens by itself when `autoOpen` says so; a card revised in place (same id)
  // stays where it is with its new content.
  const client = useOptionalAgentClient();
  useEffect(() => {
    if (!client) return;
    const known = new Set(client.store.get().cards.map((c) => c.id));
    return client.store.subscribe(() => {
      const all = client.store.get().cards;
      const { autoOpen: rule, tabs: keep, pinned: isPinned } = current.current;
      let fresh: Card | undefined;
      const waiting: Card[] = [];
      for (const c of all) {
        if (known.has(c.id)) continue;
        known.add(c.id);
        if (!isPanelCard(c)) continue;
        const allowed = typeof rule === "function" ? rule(c) : rule;
        if (allowed && !(keep && isPinned)) fresh = c;
        else if (keep) waiting.push(c);
      }
      if (fresh || waiting.length > 0) dispatch({ type: "arrive", open: fresh, waiting, tabs: keep });
      dispatch({ type: "refresh", latest: all });
    });
  }, [client]);

  const inherited = useLabels().panel;
  const words = useMemo(() => ({ ...inherited, ...labels }), [inherited, labels]);
  const value = useMemo<ChatPanelState>(
    () => ({ card, cards, tabs, open, close, select, closeTab, pinned, setPinned, unseen, width, setWidth, saveWidth, labels: words }),
    [card, cards, tabs, open, close, select, closeTab, pinned, setPinned, unseen, width, setWidth, saveWidth, words],
  );
  return <ChatPanelContext.Provider value={value}>{children}</ChatPanelContext.Provider>;
}

const titleOf = (card: Card): string | undefined => {
  const title = (card.spec as { title?: unknown }).title;
  return typeof title === "string" && title.trim() ? title.trim() : undefined;
};

/**
 * What a panel card leaves in the chat: its title and a button that brings it back to the panel.
 * `CardRenderer` draws it for a `placement: "panel"` card inside a `ChatPanelProvider`.
 */
export function PanelCardLine({ card }: { card: Card }) {
  const panel = useChatPanel();
  const showing = panel.card?.id === card.id;
  const title = titleOf(card);
  return (
    <div className={`sc-card sc-panel-line${showing ? " sc-panel-line--showing" : ""}`}>
      <span className="sc-panel-line__icon" aria-hidden>
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
          <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
          <path d="M9.5 2.75v10.5" />
        </svg>
      </span>
      <span className="sc-panel-line__text">
        {title ? <span className="sc-panel-line__title">{title}</span> : null}
        <span className="sc-muted sc-panel-line__note">{panel.labels.opened}</span>
      </span>
      <button
        type="button"
        className="sc-btn sc-btn--sm sc-panel-line__open"
        aria-pressed={showing}
        disabled={showing}
        onClick={() => panel.open(card)}
      >
        {showing ? panel.labels.showing : panel.labels.open}
      </button>
    </div>
  );
}

export type ChatPanelProps = {
  className?: string;
  /** Shown while no card is open. Default: nothing is rendered. */
  empty?: ReactNode;
  /** Draw the heading row with the card's title and a close button. Default true. */
  header?: boolean;
  /** Replaces the default card drawing, for a host that wraps the card in its own chrome. */
  children?: (card: Card) => ReactNode;
};

const Icon = ({ d, size = 16 }: { d: string; size?: number }) => (
  <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);
const CLOSE = "M4 4l8 8M12 4l-8 8";
const PIN = "M6 2.5h4M6.75 2.5v4L4.5 9h7L9.25 6.5v-4M8 9v4.5";

/**
 * The open panel card, drawn by the same renderer as in the chat with `placement: "panel"`. It fills
 * its container: give it the height of the column, drawer or sheet it sits in. With the provider's
 * `tabs`, a strip of tabs sits above it (when there is more than one) and the heading gets a pin.
 */
export function ChatPanel({ className, empty = null, header = true, children }: ChatPanelProps) {
  const panel = useChatPanel();
  const { card } = panel;
  if (!card) return empty ? <>{empty}</> : null;
  const title = titleOf(card) ?? panel.labels.untitled;
  return (
    <section className={`sc-panel${className ? ` ${className}` : ""}`} aria-label={title}>
      {header ? (
        <header className="sc-panel__header">
          <h2 className="sc-panel__title">{title}</h2>
          {panel.tabs ? (
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm sc-panel__pin"
              aria-pressed={panel.pinned}
              aria-label={panel.pinned ? panel.labels.unpin : panel.labels.pin}
              title={panel.pinned ? panel.labels.unpin : panel.labels.pin}
              onClick={() => panel.setPinned(!panel.pinned)}
            >
              <Icon d={PIN} />
            </button>
          ) : null}
          <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm sc-panel__close" aria-label={panel.labels.close} onClick={panel.close}>
            <Icon d={CLOSE} />
          </button>
        </header>
      ) : null}
      {panel.tabs && panel.cards.length > 1 ? <ChatPanelTabs /> : null}
      <div className="sc-panel__body">{children ? children(card) : <CardRenderer card={card} placement="panel" />}</div>
    </section>
  );
}

/**
 * The tab strip of a panel with `tabs`: one tab per card, a mark on the ones that arrived unseen, a close button on
 * each. Left and right arrows (and Home and End) move between tabs; `ChatPanel` draws it for you.
 */
export function ChatPanelTabs({ className }: { className?: string }) {
  const panel = useChatPanel();
  const move = (e: ReactKeyboardEvent, at: number) => {
    const last = panel.cards.length - 1;
    const to = e.key === "ArrowRight" ? (at === last ? 0 : at + 1) : e.key === "ArrowLeft" ? (at === 0 ? last : at - 1) : e.key === "Home" ? 0 : e.key === "End" ? last : -1;
    if (to === -1) return;
    e.preventDefault();
    const next = panel.cards[to]!;
    panel.select(next.id);
    (e.currentTarget.parentElement?.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[to])?.focus();
  };
  return (
    <div className={`sc-panel__tabs${className ? ` ${className}` : ""}`} role="tablist" aria-label={panel.labels.tabs}>
      {panel.cards.map((c, at) => {
        const title = titleOf(c) ?? panel.labels.untitled;
        const active = c.id === panel.card?.id;
        const fresh = panel.unseen.has(c.id);
        return (
          <span key={c.id} className={`sc-panel__tab${active ? " sc-panel__tab--active" : ""}`}>
            <button
              type="button"
              role="tab"
              id={`sc-panel-tab-${c.id}`}
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              className="sc-panel__tabbtn"
              onClick={() => panel.select(c.id)}
              onKeyDown={(e) => move(e, at)}
            >
              <span className="sc-panel__tabtitle">{title}</span>
              {fresh ? <span className="sc-panel__tabmark" role="img" aria-label={panel.labels.unseen} /> : null}
            </button>
            <button type="button" className="sc-panel__tabclose" aria-label={panel.labels.closeTab(title)} onClick={() => panel.closeTab(c.id)}>
              <Icon d={CLOSE} size={12} />
            </button>
          </span>
        );
      })}
    </div>
  );
}

/**
 * The draggable edge between the conversation and the panel, for a host that lays them side by side in one
 * container: put it between them, give the panel `width: ${panel.width}%`. It reads the container (its parent
 * element), so the width is a share of it, measured from the right. A pointer drags it; arrow keys move it by 2
 * points (10 with Shift), Home and End go to the widest and the narrowest, and a double click returns it to the default.
 */
export function ChatPanelResizeHandle({ className }: { className?: string }) {
  const panel = useChatPanel();
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: ReactPointerEvent) => {
    const box = ref.current?.parentElement?.getBoundingClientRect();
    if (!box || box.width === 0 || !ref.current?.hasPointerCapture(e.pointerId)) return;
    panel.setWidth(((box.right - e.clientX) / box.width) * 100);
  };
  const key = (e: ReactKeyboardEvent) => {
    const step = e.shiftKey ? 10 : 2;
    const next = e.key === "ArrowLeft" ? panel.width + step : e.key === "ArrowRight" ? panel.width - step : e.key === "Home" ? CHAT_PANEL_MAX_WIDTH : e.key === "End" ? CHAT_PANEL_MIN_WIDTH : null;
    if (next === null) return;
    e.preventDefault();
    panel.setWidth(next);
    queueMicrotask(panel.saveWidth);
  };
  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label={panel.labels.resize}
      aria-valuemin={CHAT_PANEL_MIN_WIDTH}
      aria-valuemax={CHAT_PANEL_MAX_WIDTH}
      aria-valuenow={Math.round(panel.width)}
      tabIndex={0}
      className={`sc-panel__handle${className ? ` ${className}` : ""}`}
      onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={move}
      onPointerUp={(e) => {
        e.currentTarget.releasePointerCapture(e.pointerId);
        panel.saveWidth();
      }}
      onDoubleClick={() => {
        panel.setWidth(CHAT_PANEL_DEFAULT_WIDTH);
        queueMicrotask(panel.saveWidth);
      }}
      onKeyDown={key}
    />
  );
}

/**
 * The panel as a bottom sheet, for a narrow screen where a column would not fit: a scrim, a dialog that takes focus,
 * Escape and a press on the scrim close it, and the page behind does not scroll. Put `ChatPanel` inside. The host
 * chooses when to use it (a media query) and holds `open`; closing calls `onClose`, usually `panel.close`.
 */
export function ChatPanelSheet({ open, onClose, label, className, children }: { open: boolean; onClose: () => void; label?: string; className?: string; children: ReactNode }) {
  const panel = useOptionalChatPanel();
  const ref = useRef<HTMLElement>(null);
  // iOS draws the keyboard over the page: while it is open the sheet takes only what is still visible.
  const viewport = useKeyboardViewport(open);
  const above = viewport?.keyboardOpen ? { top: viewport.offsetTop, height: viewport.height, bottom: "auto" } : undefined;
  useEffect(() => {
    if (!open) return;
    ref.current?.focus({ preventScroll: true });
    const was = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = was;
    };
  }, [open]);
  if (!open) return null;
  const name = label ?? panel?.labels.sheet ?? "Panel";
  return (
    <div className={`sc-panel-sheet${className ? ` ${className}` : ""}`} style={above} data-sc-keyboard={above ? "open" : undefined}>
      <button type="button" className="sc-panel-sheet__scrim" aria-label={panel?.labels.close ?? "Close panel"} tabIndex={-1} onClick={onClose} />
      <section
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={name}
        tabIndex={-1}
        className="sc-panel-sheet__body"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <div className="sc-panel-sheet__grip" aria-hidden />
        {children}
      </section>
    </div>
  );
}
