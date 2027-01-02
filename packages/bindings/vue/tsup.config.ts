import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "es2022",
  external: ["vue", "@supersolutions/super-harness-core", "@supersolutions/super-chat-client", "@supersolutions/super-chat-web"],
});
