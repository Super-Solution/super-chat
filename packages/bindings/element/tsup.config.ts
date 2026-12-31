import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "es2022",
  external: [
    "react",
    "react-dom",
    "@supersolutions/super-chat-core",
    "@supersolutions/super-chat-client",
    "@supersolutions/super-chat-react",
    "@supersolutions/super-chat-ui",
  ],
});
