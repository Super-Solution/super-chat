<script>
  import { mountChatPanel } from "@supersolutions/super-chat-web";
  import Mounted from "./Mounted.svelte";

  let props = $props();
</script>

<Mounted mount={mountChatPanel} {props} base="sc-chat-host" />
