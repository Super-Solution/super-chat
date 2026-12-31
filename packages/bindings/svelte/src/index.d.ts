import type { Component } from "svelte";
import type { Readable } from "svelte/store";
import type { AgentClient, ThreadState } from "@supersolutions/super-chat-client";
import type {
  CardMount, CodeBlockProps, LabelsOverride, MountChatPanelOptions, MountContextInspectorOptions, MountMemoryPanelOptions,
  MountSideChatOptions, MountSurfaceOptions, MountThreadListOptions, MountToastsOptions, OrbOptions, PlanProgressOptions,
  StreamingTextOptions, MountCardOptions, MountCardCatalogOptions, SuperChatOptions, ThinkingOptions, TodoListOptions,
} from "@supersolutions/super-chat-web";

export { catalogLabelsZhTW, zhTW, enLabels, createChatPanel, createSideChat, createToasts, createClips, createMemoryManager, createThreadStatuses } from "@supersolutions/super-chat-web";
export type {
  CardMount, ChatPanel as ChatPanelController, SideChat as SideChatController, Toasts as ToastController, Clips, ClipSource,
  LabelsOverride, MessageFeedback, Welcome, Suggestion, MessageAction, ToolToggle, FeedbackFormConfig, SurfaceOptions,
  SurfacePart, TodoItem, PlanStep, MountCardOptions, MountCardCatalogOptions, CardCatalogLabels,
} from "@supersolutions/super-chat-web";

/** What a card component of yours receives as props. */
export type CardComponentProps<Spec = unknown> = {
  spec: Spec;
  /** Present while the card waits for the person: report what they chose. */
  respond?: Parameters<CardMount>[2]["respond"];
  /** The spec is still streaming in. */
  partial: boolean;
  theme: "light" | "dark";
};

type Cards = {
  /** Your own cards: one Svelte component per card kind. */
  cards?: Record<string, Component<CardComponentProps<any>>>;
  class?: string;
};

export type SuperChatProps = SuperChatOptions & Cards;

/* Every component draws in the browser only. */

/** The chat. It fills the element around it, so give that one a height. */
export declare const SuperChat: Component<SuperChatProps>;

/** The saved conversations: search, group, rename, pin, delete. */
export declare const ThreadList: Component<MountThreadListOptions & { class?: string }>;

/** What the agent remembers, to read, edit and undo. */
export declare const MemoryPanel: Component<MountMemoryPanelOptions & { class?: string }>;

/** What went into the last request. */
export declare const ContextInspector: Component<MountContextInspectorOptions & { class?: string }>;

/** Cards held beside the conversation; `createChatPanel` keeps which ones. */
export declare const ChatPanel: Component<MountChatPanelOptions & Cards>;

/** A second conversation about a piece of the first; `createSideChat` keeps it. */
export declare const SideChat: Component<MountSideChatOptions & Cards>;

/** One interface the agent composed, drawn outside the chat. */
export declare const Surface: Component<MountSurfaceOptions & Cards>;

/** Short notices and the offline banner; `createToasts` shows them. */
export declare const Toasts: Component<MountToastsOptions & { class?: string }>;

/** The animated glyph for "working". */
export declare const Orb: Component<OrbOptions & { class?: string }>;

/** The reasoning block. */
export declare const Thinking: Component<ThinkingOptions & { class?: string }>;

/** A turn's working list. */
export declare const TodoList: Component<TodoListOptions & { class?: string }>;

/** The run's plan, for a rail or a header. */
export declare const PlanProgress: Component<PlanProgressOptions & { class?: string }>;

/** Text as it arrives, with a caret. */
export declare const StreamingText: Component<StreamingTextOptions & { class?: string }>;

/** Code with line numbers and copy. */
export declare const CodeBlock: Component<CodeBlockProps & { labels?: LabelsOverride } & { class?: string }>;

/** One card with no conversation around it. */
export declare const Card: Component<MountCardOptions & Cards>;

/** Every card kind, drawn from your samples: a docs page. */
export declare const CardCatalog: Component<MountCardCatalogOptions & Cards>;

/** A value such as "3/5" whose changed characters roll. */
export declare const RollingCount: Component<{ value: string; class?: string }>;

/** A Svelte component as a card. `context` hands it the context of the place the chat is used. */
export declare function svelteCard(component: Component<CardComponentProps<any>>, context?: Map<unknown, unknown>): CardMount;

/** A slice of the agent's state as a store, for your own bar, counter or "New chat" button. */
export declare function agentState<T>(client: AgentClient, select: (state: ThreadState) => T): Readable<T>;

export * from "./state.js";
