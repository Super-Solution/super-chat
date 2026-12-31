<script>
  import { mountMemoryPanel } from "@supersolutions/super-chat-web";
  import Mounted from "./Mounted.svelte";

  let props = $props();
</script>

<Mounted mount={mountMemoryPanel} {props} base="sc-chat-host" />
