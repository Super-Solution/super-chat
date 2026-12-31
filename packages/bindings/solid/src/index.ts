// Super Chat for Solid. The screens are drawn by super-chat-web; your own cards are Solid components.

import { createComponent, createEffect, createSignal, getOwner, onCleanup, runWithOwner, type Component, type Owner } from "solid-js";
import { render } from "@solidjs/web";
import type { AgentClient, ThreadState } from "@supersolutions/super-chat-client";
import {
  mountChatPanel,
  mountCodeBlock,
  mountCard,
  mountCardCatalog,
  mountRollingCount,
  mountContextInspector,
  mountMemoryPanel,
  mountOrb,
  mountPlanProgress,
  mountSideChat,
  mountStreamingText,
  mountSuperChat,
  mountSurface,
  mountThinking,
  mountThreadList,
  mountToasts,
  mountTodoList,
  snapshot,
  type CardMount,
  type MountHandle,
} from "@supersolutions/super-chat-web";

export { catalogLabelsZhTW, zhTW, enLabels, createChatPanel, createSideChat, createToasts, createClips, createMemoryManager, createThreadStatuses } from "@supersolutions/super-chat-web";
export type {
  CardMount, ChatPanel as ChatPanelController, SideChat as SideChatController, Toasts as ToastController, Clips, ClipSource,
  LabelsOverride, MessageFeedback, Welcome, Suggestion, MessageAction, ToolToggle, FeedbackFormConfig, SurfaceOptions,
  SurfacePart, TodoItem, PlanStep, MountCardOptions, MountCardCatalogOptions, CardCatalogLabels,
} from "@supersolutions/super-chat-web";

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

type Cards = {
  /** Your own cards: one Solid component per card kind. */
  cards?: Record<string, Component<CardComponentProps<any>>>;
  /** Cards that are not Solid components, for example a plugin's `mounts`. */
  renderers?: Record<string, CardMount>;
  class?: string;
};

/** One mount of super-chat-web as a component: its props are the mount's options. It draws in the browser only. */
function component<O extends object>(mountWith: (element: HTMLElement, options: O) => MountHandle<O>, base = "") {
  return (props: O & Cards) => {
    if (typeof document === "undefined") return null;
    const host = document.createElement("div");
    const owner = getOwner();
    let handle: MountHandle<O> | undefined;
    // One wrapper per component, so a card keeps its element while other props change.
    const wrapped = new Map<Component<CardComponentProps<any>>, CardMount>();

    const options = () => {
      // Every prop is read here, so a change to any of them is seen.
      const { cards, class: name, ...rest } = { ...props } as Cards & Record<string, unknown>;
      for (const key of Object.keys(rest)) rest[key] = snapshot(rest[key]);
      if (cards) {
        const own: Record<string, CardMount> = {};
        for (const [kind, card] of Object.entries(cards)) {
          let mount = wrapped.get(card);
          if (!mount) wrapped.set(card, (mount = solidCard(card, owner)));
          own[kind] = mount;
        }
        rest.renderers = { ...rest.renderers, ...own };
      }
      return { name, rest: rest as O };
    };

    createEffect(options, ({ name, rest }) => {
      host.className = [base, name].filter(Boolean).join(" ");
      if (handle) handle.update(rest);
      else handle = mountWith(host, rest);
    });
    onCleanup(() => handle?.destroy());
    return host;
  };
}

const FILL = "sc-chat-host";

export const SuperChat = /* @__PURE__ */ component(mountSuperChat, FILL);
export const ThreadList = /* @__PURE__ */ component(mountThreadList, FILL);
export const MemoryPanel = /* @__PURE__ */ component(mountMemoryPanel, FILL);
export const ContextInspector = /* @__PURE__ */ component(mountContextInspector, FILL);
export const ChatPanel = /* @__PURE__ */ component(mountChatPanel, FILL);
export const SideChat = /* @__PURE__ */ component(mountSideChat, FILL);
export const Surface = /* @__PURE__ */ component(mountSurface);
export const Toasts = /* @__PURE__ */ component(mountToasts);
export const Orb = /* @__PURE__ */ component(mountOrb);
export const Thinking = /* @__PURE__ */ component(mountThinking);
export const TodoList = /* @__PURE__ */ component(mountTodoList);
export const PlanProgress = /* @__PURE__ */ component(mountPlanProgress);
export const StreamingText = /* @__PURE__ */ component(mountStreamingText);
export const CodeBlock = /* @__PURE__ */ component(mountCodeBlock);
/** One card with no conversation around it. */
export const Card = /* @__PURE__ */ component(mountCard);
/** Every card kind, drawn from your samples: a docs page. */
export const CardCatalog = /* @__PURE__ */ component(mountCardCatalog);
export const RollingCount = /* @__PURE__ */ component(mountRollingCount);

export * from "./composables.js";
