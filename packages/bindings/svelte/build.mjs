// Svelte libraries ship their source and the app compiles it, so building is checking that the components compile.
import { readdirSync, readFileSync } from "node:fs";
import { compile, compileModule } from "svelte/compiler";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
for (const file of readdirSync(new URL("./src/", import.meta.url)).filter((name) => name.endsWith(".svelte"))) compile(read(`./src/${file}`), { filename: file });
compileModule(read("./src/card.svelte.js"), { filename: "card.svelte.js" });
console.log("svelte: compiled");
