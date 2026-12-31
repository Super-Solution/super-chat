<script>
  import { getAllContexts, onMount } from "svelte";
  import { mountSuperChat } from "@supersolutions/super-chat-web";
  import { svelteCard } from "./card.svelte.js";

  /** @type {import("./index.js").SuperChatProps} */
  let props = $props();

  const context = getAllContexts();
  // One wrapper per component, so a card keeps its element while other props change.
  const wrapped = new Map();
  let host;
  /** @type {import("@supersolutions/super-chat-web").SuperChatHandle | undefined} */
  let chat = $state.raw();

  function options() {
    const { cards, renderers, ...rest } = props;
    const own = {};
    for (const [kind, component] of Object.entries(cards ?? {})) {
      if (!wrapped.has(component)) wrapped.set(component, svelteCard(component, context));
      own[kind] = wrapped.get(component);
    }
    return { ...rest, renderers: { ...renderers, ...own } };
  }

  onMount(() => {
    chat = mountSuperChat(host, options());
    return () => chat?.destroy();
  });

  $effect(() => {
    const next = options();
    chat?.update(next);
  });
</script>

<div bind:this={host} class="sc-chat-host"></div>
