<script>
  import { mountContextInspector } from "@supersolutions/super-chat-web";
  import Mounted from "./Mounted.svelte";

  let props = $props();
</script>

<Mounted mount={mountContextInspector} {props} base="sc-chat-host" />
