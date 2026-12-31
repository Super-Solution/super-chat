<script>
  import { mountCodeBlock } from "@supersolutions/super-chat-web";
  import Mounted from "./Mounted.svelte";

  let props = $props();
</script>

<Mounted mount={mountCodeBlock} {props} />
