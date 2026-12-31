/// <reference types="svelte" />
import { mount, unmount } from "svelte";

/**
 * A Svelte component as a card. `context` hands it the context of the place the chat is used.
 *
 * @type {import("./index.js").svelteCard}
 */
export function svelteCard(component, context) {
  return (container, spec, host) => {
    const props = $state({ spec, respond: host.respond, partial: host.partial ?? false, theme: host.theme });
    const card = mount(component, { target: container, props, ...(context ? { context } : {}) });
    return {
      update(next, nextHost) {
        props.spec = next;
        props.respond = nextHost.respond;
        props.partial = nextHost.partial ?? false;
        props.theme = nextHost.theme;
      },
      destroy: () => void unmount(card),
    };
  };
}
