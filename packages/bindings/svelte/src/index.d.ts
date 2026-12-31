import type { Component } from "svelte";
import type { Readable } from "svelte/store";
import type { AgentClient, ThreadState } from "@supersolutions/super-chat-client";
import type { CardMount, SuperChatOptions } from "@supersolutions/super-chat-web";

export { zhTW, enLabels } from "@supersolutions/super-chat-web";
export type { CardMount, LabelsOverride, MessageFeedback, Welcome } from "@supersolutions/super-chat-web";

/** What a card component of yours receives as props. */
export type CardComponentProps<Spec = unknown> = {
  spec: Spec;
  /** Present while the card waits for the person: report what they chose. */
  respond?: Parameters<CardMount>[2]["respond"];
  /** The spec is still streaming in. */
  partial: boolean;
  theme: "light" | "dark";
};

export type SuperChatProps = SuperChatOptions & {
  /** Your own cards: one Svelte component per card kind. */
  cards?: Record<string, Component<CardComponentProps<any>>>;
};

/** The chat. It fills the element around it, so give that one a height. It draws in the browser only. */
export declare const SuperChat: Component<SuperChatProps>;

/** A Svelte component as a card. `context` hands it the context of the place the chat is used. */
export declare function svelteCard(component: Component<CardComponentProps<any>>, context?: Map<unknown, unknown>): CardMount;

/** A slice of the agent's state as a store, for your own bar, counter or "New chat" button. */
export declare function agentState<T>(client: AgentClient, select: (state: ThreadState) => T): Readable<T>;
