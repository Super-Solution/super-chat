<script>
  import { mountRollingCount } from "@supersolutions/super-chat-web";
  import Mounted from "./Mounted.svelte";

  let props = $props();
</script>

<Mounted mount={mountRollingCount} {props} />
