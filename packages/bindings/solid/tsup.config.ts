import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "es2022",
  external: ["solid-js", "@solidjs/web", "@supersolutions/super-harness-core", "@supersolutions/super-chat-client", "@supersolutions/super-chat-web"],
});
