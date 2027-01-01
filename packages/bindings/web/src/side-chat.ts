// The side chat: a second, small conversation beside the main one, on a client of its own. "Ask in side chat" opens it
// with the selected words already attached; nothing said there is added to the main conversation.

import { AgentClient } from "@supersolutions/super-chat-client";
import type { ExcerptClip } from "@supersolutions/super-harness-core";
import { enLabels, mergeLabels, sideChatConfigFrom, type Labels } from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "./dom.js";
import { mountSuperChat, type SuperChatHandle, type SuperChatOptions } from "./chat.js";
import { createClips, type Clips } from "./clips.js";
import { createStore } from "./store.js";
import { mount, type MountHandle } from "./host.js";

export type SideChatOptions = {
  /** The main conversation: the side one is made from its configuration, with a fresh thread that is not saved. */
  client?: AgentClient;
  /** Make the side client yourself, for example when turns run on your server. */
  createClient?: (first: ExcerptClip | null) => AgentClient;
  onOpenChange?: (open: boolean) => void;
};

export type SideChat = {
  isOpen(): boolean;
  /** The side conversation's client, once it has been opened. */
  client(): AgentClient | null;
  /** What the side composer carries. */
  clips(): Clips;
  /** Where "Add to chat" inside the side chat puts words: the main chat's clips, once it is mounted. */
  mainClips(): Clips | undefined;
  /** Open with `clip` attached. A conversation already going is continued. */
  openWith(clip: ExcerptClip): void;
  open(): void;
  /** Hide it. The conversation is kept. */
  close(): void;
  /** Throw the conversation away and start a new one. */
  restart(): void;
  /** The main chat calls this; returns the stop. */
  attach(clips: Clips): () => void;
  subscribe(listener: () => void): () => void;
};

export function createSideChat(options: SideChatOptions): SideChat {
  const store = createStore<{ isOpen: boolean; client: AgentClient | null; clips: Clips }>({ isOpen: false, client: null, clips: createClips() });
  let main: Clips | undefined;

  const ensure = (first: ExcerptClip | null): AgentClient => {
    const existing = store.get().client;
    if (existing) return existing;
    const made = options.createClient ? options.createClient(first) : options.client ? new AgentClient(sideChatConfigFrom(options.client)) : null;
    if (!made) throw new Error("createSideChat needs a createClient, or a client to copy.");
    store.set({ client: made });
    return made;
  };
  const show = (isOpen: boolean) => {
    if (store.get().isOpen === isOpen) return;
    store.set({ isOpen });
    options.onOpenChange?.(isOpen);
  };

  return {
    isOpen: () => store.get().isOpen,
    client: () => store.get().client,
    clips: () => store.get().clips,
    mainClips: () => main,
    openWith: (clip) => {
      ensure(clip);
      store.get().clips.add(clip);
      show(true);
    },
    open: () => {
      ensure(null);
      show(true);
    },
    close: () => show(false),
    restart: () => {
      store.get().client?.stop();
      store.set({ client: null, clips: createClips() });
      ensure(null);
    },
    attach: (clips) => {
      main = clips;
      return () => {
        if (main === clips) main = undefined;
      };
    },
    subscribe: store.subscribe,
  };
}

export type MountSideChatOptions = Omit<SuperChatOptions, "client" | "clips" | "sideChat" | "selectionClips" | "resume"> & {
  side: SideChat;
  /** Draw the heading row (title, new, close). Default true. */
  header?: boolean;
  /** One line shown before the first message. */
  empty?: string;
};

/** The side conversation inside the section; a chat of its own, mounted into an element the outer draw leaves alone. */
const body = view<{ options: MountSideChatOptions; labels: Labels; key?: string }, { chat?: SuperChatHandle; client?: AgentClient }>({
  state: () => ({}),
  render: () => h("div", { class: "sc-sidechat__body", external: true }),
  effect: (el, { options, labels }, state) => {
    const { side, header: _header, empty, ...chat } = options;
    const client = side.client()!;
    const next: SuperChatOptions = {
      placeholder: labels.sideChatPlaceholder,
      welcome: { title: "", text: empty ?? labels.sideChatEmpty },
      ...chat,
      client,
      clips: side.clips(),
      selectionClips: side.mainClips(),
      sideChat: undefined,
    };
    if (state.chat && state.client === client) state.chat.update(next);
    else {
      state.chat?.destroy();
      state.client = client;
      state.chat = mountSuperChat(el, next);
      // The composer is where the person goes next.
      el.querySelector<HTMLElement>(".sc-composer__input")?.focus({ preventScroll: true });
    }
  },
  destroy: (state) => state.chat?.destroy(),
});

const closeIcon = (): VNode =>
  h("svg", { viewBox: "0 0 16 16", width: 16, height: 16, fill: "none", stroke: "currentColor", "stroke-width": "1.5", "aria-hidden": true }, h("path", { d: "M4 4l8 8M12 4l-8 8" }));

/** Draws the side conversation; nothing while it is closed. Give its element the height of the column it sits in. */
export function mountSideChat(container: HTMLElement, options: MountSideChatOptions): MountHandle<MountSideChatOptions> {
  return mount(container, options, (redraw) => {
    return {
      class: "sc-sidehost",
      follow: (current) => current.side.subscribe(redraw),
      changed: (before, after) => before.side !== after.side,
      draw: (current) => {
        const { side } = current;
        if (!side.isOpen() || !side.client()) return null;
        const labels = mergeLabels(enLabels, current.labels ?? {});
        return h(
          "section",
          { key: "side", class: "sc-sidechat", "aria-label": labels.sideChat },
          current.header === false
            ? null
            : h(
                "header",
                { key: "head", class: "sc-sidechat__header" },
                h("h2", { class: "sc-sidechat__title" }, labels.sideChat),
                h("button", { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm", onClick: side.restart }, labels.sideChatNew),
                h("button", { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm sc-panel__close", "aria-label": labels.sideChatClose, onClick: side.close }, closeIcon()),
              ),
          body({ key: "body", labels, options: current }),
        );
      },
    };
  });
}
