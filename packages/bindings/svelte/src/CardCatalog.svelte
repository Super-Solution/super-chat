<script>
  import { mountCardCatalog } from "@supersolutions/super-chat-web";
  import Mounted from "./Mounted.svelte";

  let props = $props();
</script>

<Mounted mount={mountCardCatalog} {props} />
