<script>
  import { mountSideChat } from "@supersolutions/super-chat-web";
  import Mounted from "./Mounted.svelte";

  let props = $props();
</script>

<Mounted mount={mountSideChat} {props} base="sc-chat-host" />
