// Super Chat for Svelte. The conversation is drawn by super-chat-web; your own cards are Svelte components.
import { readable } from "svelte/store";

export { default as SuperChat } from "./SuperChat.svelte";
export { svelteCard } from "./card.svelte.js";
export { zhTW, enLabels } from "@supersolutions/super-chat-web";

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
