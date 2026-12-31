import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    // Point at source, not dist, so tests never run against a stale build.
    alias: {
      "@supersolutions/super-chat-core": r("./packages/core/src/index.ts"),
      "@supersolutions/super-chat-ui-core": r("./packages/ui-core/src/index.ts"),
      "@supersolutions/super-chat-server": r("./backends/typescript/server/src/index.ts"),
      "@supersolutions/super-chat-client": r("./packages/client/src/index.ts"),
      "@supersolutions/super-chat-react": r("./packages/bindings/react/src/index.ts"),
      "@supersolutions/super-chat-ui/mobile-agent": r("./packages/bindings/react-ui/src/mobile-agent.ts"),
      "@supersolutions/super-chat-ui": r("./packages/bindings/react-ui/src/index.ts"),
      "@supersolutions/super-chat-element": r("./packages/bindings/element/src/index.ts"),
      "@supersolutions/super-chat-web": r("./packages/bindings/web/src/index.ts"),
      "@supersolutions/super-chat-plugin/headless": r("./packages/integrations/plugin/src/headless.ts"),
      "@supersolutions/super-chat-plugin": r("./packages/integrations/plugin/src/index.ts"),
      "@supersolutions/super-chat-router": r("./packages/integrations/router/src/index.ts"),
    },
  },
  esbuild: { jsx: "automatic" },
  test: {
    // The playground's experience agents are tested here too: they are the demos the README describes.
    include: ["{packages,backends}/**/src/**/*.test.{ts,tsx}", "apps/playground/src/**/*.test.{ts,tsx}"],
    environment: "node",
  },
});
