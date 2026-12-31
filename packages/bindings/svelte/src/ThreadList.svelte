<script>
  import { mountThreadList } from "@supersolutions/super-chat-web";
  import Mounted from "./Mounted.svelte";

  let props = $props();
</script>

<Mounted mount={mountThreadList} {props} base="sc-chat-host" />
