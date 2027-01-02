// The side panel: a card shown beside the conversation. `createChatPanel()` holds what is in it, the chat leaves a line
// where a panel card was (`panel` option), and `mountChatPanel` draws the panel wherever the host's layout puts it.

import type { AgentClient } from "@supersolutions/super-chat-client";
import type { Card } from "@supersolutions/super-harness-core";
import {
  CHAT_PANEL_DEFAULT_WIDTH,
  CHAT_PANEL_MAX_WIDTH,
  CHAT_PANEL_MIN_WIDTH,
  clampChatPanelWidth,
  initialPanelState,
  panelReducer,
  watchKeyboardViewport,
  type ChatPanelLabels,
  type KeyboardViewport,
  type PanelAction,
  type PanelState,
} from "@supersolutions/super-chat-ui-core";
import { h, view, type Child, type VNode } from "./dom.js";
import type { Env } from "./env.js";
import { createStore } from "./store.js";
import { createEnvBase, makeEnv, mount, type CardOptions, type MountHandle } from "./host.js";
import { cardView } from "./renderer.js";

export type ChatPanelOptions = {
  /** The card the panel starts with, for a host that restores its layout. */
  initialCard?: Card | null;
  /**
   * Open a panel card as soon as it arrives in a running turn (default true). A function decides per card; with
   * `tabs`, a card it refuses waits as a tab with a mark.
   */
  autoOpen?: boolean | ((card: Card) => boolean);
  /** Keep several cards as tabs instead of showing one at a time. */
  tabs?: boolean;
  /** Keep the width and the pin in `localStorage` under this key. */
  storageKey?: string;
  /** Called whenever the panel opens a card or closes. */
  onChange?: (card: Card | null) => void;
  /** Any subset of the panel's words. */
  labels?: Partial<ChatPanelLabels>;
};

export type ChatPanelSnapshot = PanelState & { pinned: boolean; width: number };

export type ChatPanel = {
  readonly options: ChatPanelOptions;
  get(): ChatPanelSnapshot;
  subscribe(listener: () => void): () => void;
  /** The card in the panel, or `null` when it is closed. */
  card(): Card | null;
  open(card: Card): void;
  close(): void;
  select(id: string): void;
  closeTab(id: string): void;
  setPinned(on: boolean): void;
  setWidth(percent: number): void;
  saveWidth(): void;
  /** Open the panel cards that arrive in this client's turns. The chat calls it; returns the stop. */
  follow(client: AgentClient): () => void;
};

const read = (key: string | undefined, name: string): string | null => {
  try {
    return key ? localStorage.getItem(`${key}:${name}`) : null;
  } catch {
    return null;
  }
};
const write = (key: string | undefined, name: string, value: string): void => {
  try {
    if (key) localStorage.setItem(`${key}:${name}`, value);
  } catch {
    /* a preference that is not kept is asked again next time */
  }
};

export function createChatPanel(options: ChatPanelOptions = {}): ChatPanel {
  const { tabs = false, storageKey } = options;
  const kept = read(storageKey, "width");
  const store = createStore<ChatPanelSnapshot>({
    ...initialPanelState(options.initialCard ?? null),
    pinned: read(storageKey, "pinned") === "1",
    width: kept === null ? CHAT_PANEL_DEFAULT_WIDTH : clampChatPanelWidth(kept),
  });
  const card = () => {
    const { cards, activeId } = store.get();
    return cards.find((c) => c.id === activeId) ?? null;
  };
  const dispatch = (action: PanelAction) => {
    const before = store.get();
    const next = panelReducer(before, action);
    if (next === before) return;
    store.set(next);
    if (next.activeId !== before.activeId) options.onChange?.(card());
  };
  return {
    options,
    get: store.get,
    subscribe: store.subscribe,
    card,
    open: (next) => dispatch({ type: "open", card: next, tabs }),
    close: () => dispatch({ type: "close", tabs }),
    select: (id) => dispatch({ type: "select", id }),
    closeTab: (id) => dispatch({ type: "closeTab", id }),
    setPinned: (on) => {
      store.set({ pinned: on });
      write(storageKey, "pinned", on ? "1" : "0");
    },
    setWidth: (percent) => store.set({ width: clampChatPanelWidth(percent) }),
    saveWidth: () => write(storageKey, "width", String(store.get().width)),
    follow: (client) => {
      // Cards already in the conversation never open by themselves.
      const known = new Set(client.store.get().cards.map((c) => c.id));
      return client.store.subscribe(() => {
        const all = client.store.get().cards;
        const rule = options.autoOpen ?? true;
        let fresh: Card | undefined;
        const waiting: Card[] = [];
        for (const c of all) {
          if (known.has(c.id)) continue;
          known.add(c.id);
          if (c.placement !== "panel" || c.expired) continue;
          const allowed = typeof rule === "function" ? rule(c) : rule;
          if (allowed && !(tabs && store.get().pinned)) fresh = c;
          else if (tabs) waiting.push(c);
        }
        if (fresh || waiting.length) dispatch({ type: "arrive", open: fresh, waiting, tabs });
        dispatch({ type: "refresh", latest: all });
      });
    },
  };
}

const titleOf = (card: Card): string | undefined => {
  const title = (card.spec as { title?: unknown }).title;
  return typeof title === "string" && title.trim() ? title.trim() : undefined;
};

const words = (env: Env, panel: ChatPanel): ChatPanelLabels => ({ ...env.labels.panel, ...panel.options.labels });

const icon = (d: string, size = 16): VNode =>
  h("svg", { viewBox: "0 0 16 16", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": true }, h("path", { d }));
const CLOSE = "M4 4l8 8M12 4l-8 8";
const PIN = "M6 2.5h4M6.75 2.5v4L4.5 9h7L9.25 6.5v-4M8 9v4.5";

/** What a panel card leaves in the chat: its title and a button that brings it back to the panel. */
export const panelLine = view<{ env: Env; card: Card; panel: ChatPanel; key?: string | number }, { unsubscribe?: () => void }>({
  state: () => ({}),
  render: ({ env, card, panel }, state, api) => {
    state.unsubscribe ??= panel.subscribe(api.redraw);
    const showing = panel.card()?.id === card.id;
    const title = titleOf(card);
    const labels = words(env, panel);
    return h(
      "div",
      { class: `sc-card sc-panel-line${showing ? " sc-panel-line--showing" : ""}` },
      h(
        "span",
        { class: "sc-panel-line__icon", "aria-hidden": true },
        h("svg", { viewBox: "0 0 16 16", width: 16, height: 16, fill: "none", stroke: "currentColor", "stroke-width": "1.5" }, h("rect", { x: "1.75", y: "2.75", width: "12.5", height: "10.5", rx: "2" }), h("path", { d: "M9.5 2.75v10.5" })),
      ),
      h(
        "span",
        { class: "sc-panel-line__text" },
        title ? h("span", { class: "sc-panel-line__title" }, title) : null,
        h("span", { class: "sc-muted sc-panel-line__note" }, labels.opened),
      ),
      h("button", { type: "button", class: "sc-btn sc-btn--sm sc-panel-line__open", "aria-pressed": showing, disabled: showing, onClick: () => panel.open(card) }, showing ? labels.showing : labels.open),
    );
  },
  destroy: (state) => state.unsubscribe?.(),
});

export type MountChatPanelOptions = CardOptions & {
  client: AgentClient;
  panel: ChatPanel;
  /** Draw the heading row with the card's title and a close button. Default true. */
  header?: boolean;
  /** Text shown while no card is open. Default: nothing. */
  empty?: string;
  /** Draw a draggable edge before the panel, for a host that lays it beside the chat in one container. */
  resizable?: boolean;
  /** Draw the panel as a bottom sheet over the page, for a narrow screen. */
  sheet?: boolean;
};

function tabStrip(env: Env, panel: ChatPanel): VNode {
  const { cards, activeId, unseen } = panel.get();
  const labels = words(env, panel);
  return h(
    "div",
    { key: "tabs", class: "sc-panel__tabs", role: "tablist", "aria-label": labels.tabs },
    cards.map((c, at) => {
      const title = titleOf(c) ?? labels.untitled;
      const active = c.id === activeId;
      return h(
        "span",
        { key: c.id, class: `sc-panel__tab${active ? " sc-panel__tab--active" : ""}` },
        h(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": active,
            tabindex: active ? 0 : -1,
            class: "sc-panel__tabbtn",
            onClick: () => panel.select(c.id),
            onKeyDown: (e: KeyboardEvent) => {
              const last = cards.length - 1;
              const to = e.key === "ArrowRight" ? (at === last ? 0 : at + 1) : e.key === "ArrowLeft" ? (at === 0 ? last : at - 1) : e.key === "Home" ? 0 : e.key === "End" ? last : -1;
              if (to === -1) return;
              e.preventDefault();
              panel.select(cards[to]!.id);
              (e.currentTarget as HTMLElement).parentElement?.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
            },
          },
          h("span", { class: "sc-panel__tabtitle" }, title),
          unseen.includes(c.id) ? h("span", { class: "sc-panel__tabmark", role: "img", "aria-label": labels.unseen }) : null,
        ),
        h("button", { type: "button", class: "sc-panel__tabclose", "aria-label": labels.closeTab(title), onClick: () => panel.closeTab(c.id) }, icon(CLOSE, 12)),
      );
    }),
  );
}

function body(env: Env, options: MountChatPanelOptions): Child {
  const { panel } = options;
  const card = panel.card();
  const labels = words(env, panel);
  if (!card) return options.empty ? h("p", { class: "sc-muted" }, options.empty) : null;
  const title = titleOf(card) ?? labels.untitled;
  const { pinned, cards } = panel.get();
  return h(
    "section",
    { key: "panel", class: "sc-panel", "aria-label": title },
    options.header === false
      ? null
      : h(
          "header",
          { key: "head", class: "sc-panel__header" },
          h("h2", { class: "sc-panel__title" }, title),
          panel.options.tabs
            ? h("button", { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm sc-panel__pin", "aria-pressed": pinned, "aria-label": pinned ? labels.unpin : labels.pin, title: pinned ? labels.unpin : labels.pin, onClick: () => panel.setPinned(!pinned) }, icon(PIN))
            : null,
          h("button", { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm sc-panel__close", "aria-label": labels.close, onClick: panel.close }, icon(CLOSE)),
        ),
    panel.options.tabs && cards.length > 1 ? tabStrip(env, panel) : null,
    h("div", { key: "body", class: "sc-panel__body" }, cardView({ env, card, placement: "panel", key: card.id })),
  );
}

function resizeHandle(env: Env, panel: ChatPanel): VNode {
  const labels = words(env, panel);
  const { width } = panel.get();
  const drag = (e: PointerEvent) => {
    const el = e.currentTarget as HTMLElement;
    // The handle and the panel sit in the host's element; the width is a share of the element around that.
    const box = el.closest(".sc-panelhost")?.parentElement?.parentElement?.getBoundingClientRect();
    if (!box || box.width === 0 || !el.hasPointerCapture(e.pointerId)) return;
    panel.setWidth(((box.right - e.clientX) / box.width) * 100);
  };
  return h("div", {
    key: "handle",
    role: "separator",
    "aria-orientation": "vertical",
    "aria-label": labels.resize,
    "aria-valuemin": CHAT_PANEL_MIN_WIDTH,
    "aria-valuemax": CHAT_PANEL_MAX_WIDTH,
    "aria-valuenow": Math.round(width),
    tabindex: 0,
    class: "sc-panel__handle",
    onPointerDown: (e: PointerEvent) => (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId),
    onPointerMove: drag,
    onPointerUp: (e: PointerEvent) => {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      panel.saveWidth();
    },
    onDblClick: () => {
      panel.setWidth(CHAT_PANEL_DEFAULT_WIDTH);
      panel.saveWidth();
    },
    onKeyDown: (e: KeyboardEvent) => {
      const step = e.shiftKey ? 10 : 2;
      const next = e.key === "ArrowLeft" ? width + step : e.key === "ArrowRight" ? width - step : e.key === "Home" ? CHAT_PANEL_MAX_WIDTH : e.key === "End" ? CHAT_PANEL_MIN_WIDTH : null;
      if (next === null) return;
      e.preventDefault();
      panel.setWidth(next);
      panel.saveWidth();
    },
  });
}

/** The panel as a bottom sheet: a scrim, a dialog that takes focus; Escape and a press outside close it. */
const sheet = view<{ env: Env; panel: ChatPanel; content: Child; key?: string }, { stop?: () => void; viewport?: KeyboardViewport | null; overflow?: string; focused?: boolean }>({
  state: () => ({}),
  render: ({ env, panel, content }, state, api) => {
    state.stop ??= watchKeyboardViewport((viewport) => {
      state.viewport = viewport;
      api.redraw();
    });
    const labels = words(env, panel);
    const view_ = state.viewport;
    const above = view_?.keyboardOpen ? { top: `${view_.offsetTop}px`, height: `${view_.height}px`, bottom: "auto" } : undefined;
    return h(
      "div",
      { class: "sc-panel-sheet", style: above, "data-sc-keyboard": above ? "open" : undefined },
      h("button", { type: "button", class: "sc-panel-sheet__scrim", "aria-label": labels.close, tabindex: -1, onClick: panel.close }),
      h(
        "section",
        {
          role: "dialog",
          "aria-modal": "true",
          "aria-label": labels.sheet,
          tabindex: -1,
          class: "sc-panel-sheet__body",
          onKeyDown: (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            panel.close();
          },
        },
        h("div", { class: "sc-panel-sheet__grip", "aria-hidden": true }),
        content,
      ),
    );
  },
  effect: (el, _props, state) => {
    if (state.focused) return;
    state.focused = true;
    el.querySelector<HTMLElement>(".sc-panel-sheet__body")?.focus({ preventScroll: true });
    state.overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  },
  destroy: (state) => {
    state.stop?.();
    if (state.focused) document.body.style.overflow = state.overflow ?? "";
  },
});

/** Draws the panel. Its element takes the panel's width (percent) when `resizable`, and nothing while it is closed. */
export function mountChatPanel(container: HTMLElement, options: MountChatPanelOptions): MountHandle<MountChatPanelOptions> {
  return mount(container, options, (redraw) => {
    const base = createEnvBase(redraw);
    let env: Env;
    let root: HTMLElement | undefined;
    return {
      class: "sc-panelhost",
      options: (current) => {
        env = makeEnv(current.client, current, base);
      },
      follow: (current) => current.panel.subscribe(redraw),
      changed: (before, after) => before.panel !== after.panel,
      draw: (current) => {
        root ??= container.querySelector<HTMLElement>(":scope > .sc-panelhost") ?? undefined;
        const { panel } = current;
        const open = panel.card() !== null;
        if (root) {
          root.style.width = current.resizable && !current.sheet && open ? `${panel.get().width}%` : "";
          root.hidden = !open && !current.empty;
        }
        const content = body(env, current);
        if (current.sheet) return open ? sheet({ key: "sheet", env, panel, content }) : null;
        return [current.resizable && open ? resizeHandle(env, panel) : null, content];
      },
    };
  });
}
