<script>
  import { getAllContexts, onMount } from "svelte";
  import { snapshot } from "@supersolutions/super-chat-web";
  import { svelteCard } from "./card.svelte.js";

  // One mount of super-chat-web as a component: `props` are the mount's options.
  let { mount: mountWith, props, base = "" } = $props();

  const context = getAllContexts();
  // One wrapper per component, so a card keeps its element while other props change.
  const wrapped = new Map();
  let host;
  let handle = $state.raw();

  function options() {
    const { cards, class: name, ...rest } = props;
    for (const key of Object.keys(rest)) rest[key] = snapshot(rest[key]);
    if (cards) {
      const own = {};
      for (const [kind, component] of Object.entries(cards)) {
        if (!wrapped.has(component)) wrapped.set(component, svelteCard(component, context));
        own[kind] = wrapped.get(component);
      }
      rest.renderers = { ...rest.renderers, ...own };
    }
    return rest;
  }

  onMount(() => {
    handle = mountWith(host, options());
    return () => handle?.destroy();
  });

  $effect(() => {
    const next = options();
    handle?.update(next);
  });
</script>

<div bind:this={host} class={[base, props.class]}></div>
