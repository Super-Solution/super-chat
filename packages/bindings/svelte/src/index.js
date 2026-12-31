// Super Chat for Svelte. The screens are drawn by super-chat-web; your own cards are Svelte components.
import { readable } from "svelte/store";

export { default as SuperChat } from "./SuperChat.svelte";
export { default as ThreadList } from "./ThreadList.svelte";
export { default as MemoryPanel } from "./MemoryPanel.svelte";
export { default as ContextInspector } from "./ContextInspector.svelte";
export { default as ChatPanel } from "./ChatPanel.svelte";
export { default as SideChat } from "./SideChat.svelte";
export { default as Surface } from "./Surface.svelte";
export { default as Toasts } from "./Toasts.svelte";
export { default as Orb } from "./Orb.svelte";
export { default as Thinking } from "./Thinking.svelte";
export { default as TodoList } from "./TodoList.svelte";
export { default as PlanProgress } from "./PlanProgress.svelte";
export { default as StreamingText } from "./StreamingText.svelte";
export { default as CodeBlock } from "./CodeBlock.svelte";
export { default as Card } from "./Card.svelte";
export { default as CardCatalog } from "./CardCatalog.svelte";
export { default as RollingCount } from "./RollingCount.svelte";
export { svelteCard } from "./card.svelte.js";
export * from "./state.js";
export { catalogLabelsZhTW, zhTW, enLabels, createChatPanel, createSideChat, createToasts, createClips, createMemoryManager, createThreadStatuses } from "@supersolutions/super-chat-web";

/**
 * A slice of the agent's state as a store, for your own bar, counter or "New chat" button.
 *
 * @type {import("./index.js").agentState}
 */
export function agentState(client, select) {
  return readable(select(client.store.get()), (set) => {
    set(select(client.store.get()));
    return client.store.subscribe(() => set(select(client.store.get())));
  });
}
