<script>
  import { mountSuperChat } from "@supersolutions/super-chat-web";
  import Mounted from "./Mounted.svelte";

  let props = $props();
</script>

<Mounted mount={mountSuperChat} {props} base="sc-chat-host" />
