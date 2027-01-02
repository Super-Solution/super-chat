// SupWallet's actions as an MCP server (Streamable HTTP), from the same
// definitions the chat agent uses. Connect Claude Code to it with:
//
//   claude mcp add --transport http supwallet http://localhost:3210/api/supwallet/mcp
//
// `getPositions` and `simulateAgentAction` (observer) run directly;
// `executeAgentAction` (executor, confirm) asks through MCP elicitation first,
// and is refused for a client that cannot ask. Everything is synthetic: nothing
// is signed and no funds move. `authorize` is required (the server exposes a
// confirm action); this one is dev-only and refuses any request that did not
// reach a loopback host. See docs/guide/actions.md.

import { createMcpServer } from "@supersolutions/super-harness-server/host";
import { supWalletActions } from "../../../../agent/experiences/defi";
import { supWalletDemoAuthorize } from "../../../../agent/experiences/supwallet-authorize";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const server = createMcpServer({
  name: "supwallet",
  version: "0.9.0",
  instructions:
    "SupWallet's synthetic policy vault. Read positions, simulate an action against the policy, then execute it; execution asks the person first. Nothing is signed and no funds move.",
  actions: supWalletActions({ readMs: 150, simulateMs: 200, executeMs: 400 }),
  presets: ["observer", "executor"],
  authorize: supWalletDemoAuthorize(),
});

export const POST = (request: Request) => server.handle(request);
export const GET = (request: Request) => server.handle(request);
export const DELETE = (request: Request) => server.handle(request);
