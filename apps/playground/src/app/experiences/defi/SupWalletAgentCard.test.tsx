import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CardRenderer, CardRendererProvider, type CardRendererMap } from "@supersolutions/super-chat-ui";
import { CardRegistry, BUILTIN_CARDS, type Card } from "@supersolutions/super-harness-core";
import { SUPWALLET_ACTION_CARD, SUPWALLET_ACTION_KIND, proposalSpec, type SupWalletActionSpec } from "../../../agent/experiences/defi";
import { SupWalletActionCardView, phaseOf } from "./SupWalletAgentCard";

const spec = proposalSpec("compose", { policyBefore: "29.4%", policyAfter: "17.6%" });
const card = (extra: Partial<Card> = {}): Card => ({ id: "card_1", callId: "call_1", spec, ...extra });
const render = (props: Parameters<typeof SupWalletActionCardView>[0]) => renderToStaticMarkup(<SupWalletActionCardView {...props} />);

describe("SupWallet's card renderer", () => {
  it("asks for a decision only while the run is waiting on it", () => {
    const html = render({ spec, card: card(), respond: () => {} });
    expect(html).toContain("Run with agent");
    expect(html).toContain("Not now");
    expect(html).toContain("48,972 USDC");
    expect(html).toContain("29.4% → 17.6%");
  });

  it("reads as expired when its payload was shed, or when nobody is waiting on it any more", () => {
    // Shed from saved history.
    expect(render({ spec, card: card({ expired: true }) })).toContain("no longer waiting for an answer");
    // Reloaded from a saved thread while it was still a question: no `respond`, no answer.
    const reloaded = render({ spec, card: card() });
    expect(reloaded).toContain("no longer waiting for an answer");
    expect(reloaded).not.toContain("Run with agent");
  });

  it("shows the receipt once the execution tool settled it, and the outcome of a no", () => {
    const settled: SupWalletActionSpec = { ...spec, status: "settled", digest: "mock_ab12…cd34" };
    expect(SUPWALLET_ACTION_CARD.validate(settled).ok).toBe(true);
    const html = render({ spec: settled, card: card({ spec: settled }), answered: true });
    expect(html).toContain("Transaction confirmed");
    expect(html).toContain("mock_ab12…cd34");
    expect(render({ spec, card: card({ action: { cardId: "card_1", kind: SUPWALLET_ACTION_KIND, type: "cancel", at: 1 } }), answered: true })).toContain("You declined");
  });

  it("derives its phase from the card, never from page state", () => {
    expect(phaseOf(spec, card(), { pending: true, executing: false })).toBe("proposal");
    expect(phaseOf(spec, card({ action: { cardId: "card_1", kind: SUPWALLET_ACTION_KIND, type: "confirm", at: 1 } }), { pending: false, executing: true })).toBe("executing");
    expect(phaseOf(spec, card({ action: { cardId: "card_1", kind: SUPWALLET_ACTION_KIND, type: "confirm", at: 1 } }), { pending: false, executing: false })).toBe("stopped");
  });

  it("is reached through CardRendererProvider like any registered kind", () => {
    const registry = new CardRegistry([...BUILTIN_CARDS, SUPWALLET_ACTION_CARD]);
    const renderers: CardRendererMap = { [SUPWALLET_ACTION_KIND]: SupWalletActionCardView as CardRendererMap[string] };
    const html = renderToStaticMarkup(
      <CardRendererProvider renderers={renderers} registry={registry}>
        <CardRenderer card={card()} respond={() => {}} />
      </CardRendererProvider>,
    );
    expect(html).toContain("Run with agent");
  });
});
