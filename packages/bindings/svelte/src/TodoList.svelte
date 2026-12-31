<script>
  import { mountTodoList } from "@supersolutions/super-chat-web";
  import Mounted from "./Mounted.svelte";

  let props = $props();
</script>

<Mounted mount={mountTodoList} {props} />
