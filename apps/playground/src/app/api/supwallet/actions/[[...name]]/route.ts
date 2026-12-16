// SupWallet's actions over plain HTTP: `GET /api/supwallet/actions` lists them,
// `POST /api/supwallet/actions/:name` runs one. A `confirm` action answers 409
// `needs_confirmation` with its approval wording until the caller confirms; this
// demo takes the header `x-supwallet-confirmed: yes` as that confirmation, where
// a real host would check that its signed-in person said yes.

import { createActionHandler } from "@supersolutions/super-chat-server";
import { supWalletActions } from "../../../../../agent/experiences/defi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handler = createActionHandler({
  actions: supWalletActions({ readMs: 150, simulateMs: 200, executeMs: 400 }),
  presets: ["observer", "executor"],
  basePath: "/api/supwallet/actions",
  authorize: (request) => (request?.headers.get("x-supwallet-confirmed") === "yes" ? { confirmed: true } : true),
});

export const GET = (request: Request) => handler(request);
export const POST = (request: Request) => handler(request);
