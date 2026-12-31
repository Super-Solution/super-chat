// Super Chat for Solid. The conversation is drawn by super-chat-web; your own cards are Solid components.

import { createComponent, createEffect, createSignal, getOwner, onCleanup, runWithOwner, type Component, type Owner } from "solid-js";
import { render } from "@solidjs/web";
import type { AgentClient, ThreadState } from "@supersolutions/super-chat-client";
import { mountSuperChat, type CardMount, type SuperChatHandle, type SuperChatOptions } from "@supersolutions/super-chat-web";

export { zhTW, enLabels } from "@supersolutions/super-chat-web";
export type { CardMount, LabelsOverride, MessageFeedback, Welcome } from "@supersolutions/super-chat-web";

type Mounted = Parameters<CardMount>;

/** What a card component of yours receives as props. */
export type CardComponentProps<Spec = unknown> = {
  spec: Spec;
  /** Present while the card waits for the person: report what they chose. */
  respond?: Mounted[2]["respond"];
  /** The spec is still streaming in. */
  partial: boolean;
  theme: "light" | "dark";
};

/** A Solid component as a card. `owner` hands it the context of the place the chat is used. */
export function solidCard(component: Component<CardComponentProps<any>>, owner?: Owner | null): CardMount {
  return (container, spec, context) => {
    const [state, setState] = createSignal({ spec, context }, { ownedWrite: true });
    const props: CardComponentProps = {
      get spec() {
        return state().spec;
      },
      get respond() {
        return state().context.respond;
      },
      get partial() {
        return state().context.partial ?? false;
      },
      get theme() {
        return state().context.theme;
      },
    };
    const draw = () => render(() => createComponent(component, props), container);
    const dispose = owner ? runWithOwner(owner, draw) : draw();
    return { update: (next, nextContext) => void setState({ spec: next, context: nextContext }), destroy: () => dispose() };
  };
}

/** A slice of the agent's state as a signal, for your own bar, counter or "New chat" button. */
export function useAgentState<T>(client: AgentClient, select: (state: ThreadState) => T): () => T {
  const [state, setState] = createSignal(client.store.get(), { ownedWrite: true });
  onCleanup(client.store.subscribe(() => void setState(client.store.get())));
  return () => select(state());
}

export type SuperChatProps = SuperChatOptions & {
  /** Your own cards: one Solid component per card kind. */
  cards?: Record<string, Component<CardComponentProps<any>>>;
};

/** The chat. It fills the element around it, so give that one a height. It draws in the browser only. */
export function SuperChat(props: SuperChatProps) {
  if (typeof document === "undefined") return null;
  const host = document.createElement("div");
  host.className = "sc-chat-host";
  const owner = getOwner();
  let chat: SuperChatHandle | undefined;
  // One wrapper per component, so a card keeps its element while other props change.
  const wrapped = new Map<Component<CardComponentProps<any>>, CardMount>();

  const options = (): SuperChatOptions => {
    const own: Record<string, CardMount> = {};
    for (const [kind, component] of Object.entries(props.cards ?? {})) {
      let mount = wrapped.get(component);
      if (!mount) wrapped.set(component, (mount = solidCard(component, owner)));
      own[kind] = mount;
    }
    // Every prop is read here, so a change to any of them is seen.
    const { cards, ...rest } = { ...props };
    return { ...rest, renderers: { ...props.renderers, ...own } };
  };

  createEffect(options, (next) => {
    if (chat) chat.update(next);
    else chat = mountSuperChat(host, next);
  });
  onCleanup(() => chat?.destroy());
  return host;
}
