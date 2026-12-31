// Svelte libraries ship their source and the app compiles it, so building is checking that the components compile.
import { readFileSync } from "node:fs";
import { compile, compileModule } from "svelte/compiler";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
compile(read("./src/SuperChat.svelte"), { filename: "SuperChat.svelte" });
compileModule(read("./src/card.svelte.js"), { filename: "card.svelte.js" });
console.log("svelte: compiled");
