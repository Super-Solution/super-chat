// The playground's stand-in for a session check on SupWallet's action routes.
//
// `createActionHandler` and `createMcpServer` refuse to start without
// `authorize` once they expose anything that is not a read, so the demo routes
// need one. This one is for local development only: it lets a call through
// when it reached the server on a loopback host (or came over stdio, which is a
// local process by definition), and refuses everything else. A real host checks
// its signed-in person here instead, and passes their id on as `vars`.

import type { ActionAuthorize } from "@supersolutions/super-harness-server/host";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** True when `request` reached this server on a loopback host (or there is no request: stdio). */
export function isLocalDemoRequest(request: Request | undefined): boolean {
  if (!request) return true;
  try {
    const host = new URL(request.url).hostname;
    return LOOPBACK.has(host) || host.endsWith(".localhost");
  } catch {
    return false;
  }
}

/**
 * Dev-only `authorize` for SupWallet. Off loopback every call is refused, reads
 * included. `confirmHeader`, for the HTTP route, takes `x-supwallet-confirmed: yes`
 * as the person's yes to a `confirm` action; over MCP the server asks through
 * elicitation instead.
 */
export function supWalletDemoAuthorize(options: { confirmHeader?: boolean } = {}): ActionAuthorize {
  return (request) => {
    if (!isLocalDemoRequest(request)) return false;
    if (options.confirmHeader && request?.headers.get("x-supwallet-confirmed") === "yes") return { confirmed: true, vars: { session: "demo" } };
    return { vars: { session: "demo" } };
  };
}
