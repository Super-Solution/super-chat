import { readFileSync, writeFileSync } from "node:fs";
import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "es2022",
  external: [
    "@supersolutions/super-harness-core",
    "@supersolutions/super-chat-client",
    "@supersolutions/super-chat-ui-core",
    "@supersolutions/super-protocol",
  ],
  // One stylesheet for every binding: react-ui's is the source, and what only a mounted chat needs is added after it.
  onSuccess: async () => writeFileSync("dist/styles.css", readFileSync("../react-ui/src/styles.css", "utf8") + readFileSync("src/chat.css", "utf8")),
});
