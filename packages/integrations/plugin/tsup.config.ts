import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", headless: "src/headless.ts" },
  format: ["esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "es2022",
  external: ["react", "@supersolutions/super-harness-core", "@supersolutions/super-chat-ui", "@supersolutions/super-protocol"],
});
