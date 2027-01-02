import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BUILTIN_CARDS, CardRegistry, defineCardKind, type Card as CardData } from "@supersolutions/super-harness-core";
import { Card } from "./Card.js";
import { defineCardView } from "./define-card-view.js";
import { BUILTIN_RENDERERS } from "./index.js";
import { CardRenderer, CardRendererProvider, useInteractiveKinds, type CardExpiredProps, type CardRendererProps } from "../renderer-registry.js";

type Quote = { kind: "quote"; vendor: string; price: number };

const quote = defineCardKind({
  kind: "quote",
  summary: "One offer with its price.",
  schema: { type: "object", required: ["vendor", "price"], properties: { vendor: { type: "string" }, price: { type: "number" } } },
});

function QuoteView({ spec }: CardRendererProps<Quote>) {
  return (
    <Card.Root>
      <Card.Header overline="Quote" title={spec.vendor} />
      <Card.Body>{spec.price}</Card.Body>
    </Card.Root>
  );
}

function QuoteExpired({ card }: CardExpiredProps) {
  return <Card.Root className="sc-card--muted">Quote gone{card.action ? `, answered ${card.action.type}` : ""}</Card.Root>;
}

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("defineCardView", () => {
  it("pairs the kind with its view, schema types enforced", () => {
    const view = defineCardView(quote, QuoteView);
    expect(view.kind).toBe("quote");
    expect(view.definition).toBe(quote); // already defined: defineCardKind hands it back
    expect(view.Expired).toBeUndefined();
    // A kind written without defineCardKind still gets its schema types checked.
    const raw = defineCardView({ kind: "raw", summary: "x", schema: { type: "object", properties: { n: { type: "number" } } } }, QuoteView as never);
    expect(raw.definition.validate({ kind: "raw", n: "1" })).toMatchObject({ ok: false, error: "raw.n must be a number (got string)." });
  });

  it("renders through CardRendererProvider's cards, beside the built-ins", () => {
    const view = defineCardView(quote, QuoteView);
    const card: CardData = { id: "q1", spec: { kind: "quote", vendor: "Acme", price: 120 } };
    const html = renderToStaticMarkup(
      <CardRendererProvider renderers={BUILTIN_RENDERERS} cards={[view]}>
        <CardRenderer card={card} />
        <CardRenderer card={{ id: "t1", spec: { kind: "stats", items: [{ label: "Users", value: 3 }] } }} />
      </CardRendererProvider>,
    );
    expect(html).toContain('<div class="sc-card__overline">Quote</div><div class="sc-card__title">Acme</div>');
    expect(text(html)).toContain("Users");
  });

  it("adds the view's kind to the registry the UI checks, so an interactive custom kind is one", () => {
    const ask = defineCardKind({ kind: "ask", summary: "A question.", schema: { type: "object" }, interactive: true });
    const view = defineCardView(ask, () => null);
    let seen: boolean | undefined;
    function Probe() {
      seen = useInteractiveKinds()("ask");
      return null;
    }
    renderToStaticMarkup(
      <CardRendererProvider registry={new CardRegistry(BUILTIN_CARDS)} cards={[view]}>
        <Probe />
      </CardRendererProvider>,
    );
    expect(seen).toBe(true);
    // And a partial spec of it is never drawn: a half-received question must not be answerable.
    const partial = renderToStaticMarkup(
      <CardRendererProvider cards={[defineCardView(ask, () => <p>asked</p>)]}>
        <CardRenderer card={{ id: "a", spec: { kind: "ask" } }} partial />
      </CardRendererProvider>,
    );
    expect(partial).toBe("");
  });
});

describe("a custom card's own expired state", () => {
  const expiredCard: CardData = {
    id: "q2",
    spec: { kind: "quote" },
    expired: true,
    action: { cardId: "q2", kind: "quote", type: "confirm", at: 1 },
  };

  it("is drawn by the view that asked for it, with the answer that survived", () => {
    const view = defineCardView(quote, QuoteView, { expired: QuoteExpired });
    const html = renderToStaticMarkup(
      <CardRendererProvider cards={[view]}>
        <CardRenderer card={expiredCard} />
      </CardRendererProvider>,
    );
    expect(text(html)).toBe("Quote gone, answered confirm");
    expect(html).not.toContain("expired from saved history");
  });

  it("falls back to the kit's line for a view that did not ask, and never calls that view", () => {
    const render = vi.fn(QuoteView);
    const html = renderToStaticMarkup(
      <CardRendererProvider cards={[defineCardView(quote, render)]}>
        <CardRenderer card={expiredCard} />
      </CardRendererProvider>,
    );
    expect(text(html)).toBe("This result expired from saved history. Ask again to refresh it.");
    expect(render).not.toHaveBeenCalled();
  });
});
