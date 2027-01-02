// SupWallet's actions over plain HTTP: `GET /api/supwallet/actions` lists them,
// `POST /api/supwallet/actions/:name` runs one. A `confirm` action answers 409
// `needs_confirmation` with its approval wording until the caller confirms; this
// demo takes the header `x-supwallet-confirmed: yes` as that confirmation, where
// a real host would check that its signed-in person said yes. `authorize` is
// required here (the handler exposes a confirm action); this one is dev-only and
// refuses any request that did not reach a loopback host.

import { createActionHandler } from "@supersolutions/super-harness-server/host";
import { supWalletActions } from "../../../../../agent/experiences/defi";
import { supWalletDemoAuthorize } from "../../../../../agent/experiences/supwallet-authorize";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handler = createActionHandler({
  actions: supWalletActions({ readMs: 150, simulateMs: 200, executeMs: 400 }),
  presets: ["observer", "executor"],
  basePath: "/api/supwallet/actions",
  authorize: supWalletDemoAuthorize({ confirmHeader: true }),
});

export const GET = (request: Request) => handler(request);
export const POST = (request: Request) => handler(request);
