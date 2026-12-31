// Super Chat for pages without a UI framework, and the drawing layer the Vue, Svelte and Solid bindings share.

export { mountSuperChat, type SuperChatHandle, type SuperChatOptions } from "./chat.js";
export type { Welcome, ThreadOptions } from "./thread.js";
export type { ComposerOptions } from "./composer.js";
export type { MessageFeedback } from "./env.js";
export type { CardMount } from "@supersolutions/super-protocol";
export { zhTW, enLabels, type Labels, type LabelsOverride } from "@supersolutions/super-chat-ui-core";
