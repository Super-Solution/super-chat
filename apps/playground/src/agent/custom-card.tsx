"use client";

// One custom card, end to end: the kind (what the model may send) and the view (how it is drawn) in one
// file. The /cards page registers both and shows the card live, answered, rejected by its validator and
// expired. docs/guide/custom-cards.md walks through the same file.

import { defineCardKind } from "@supersolutions/super-harness-core";
import { Card, defineCardView, type CardExpiredProps, type CardRendererProps } from "@supersolutions/super-chat-ui";

/** The spec, as the model sends it. A custom kind may name its domain: it belongs to one. */
export type VendorQuote = {
  kind: "vendorQuote";
  vendor: string;
  price: number;
  currency?: string;
  terms?: string[];
  recommendation?: string;
};

export const vendorQuote = defineCardKind({
  kind: "vendorQuote",
  summary: "One vendor's offer with its price and terms, for the user to accept or decline.",
  schema: {
    type: "object",
    required: ["vendor", "price"],
    properties: {
      vendor: { type: "string" },
      price: { type: "number" },
      currency: { type: "string", description: "ISO 4217 code; default USD." },
      terms: { type: "array", items: { type: "string" } },
      recommendation: { type: "string", description: "One sentence: why take it, or why not." },
    },
  },
  interactive: true,
  // What a replayed card costs in context: a few tokens per term on top of the fields.
  estimateTokens: (spec) => 40 + 12 * ((spec as VendorQuote).terms?.length ?? 0),
  // The schema checks types; the rest is the kind's own rule, worded so the model can fix it.
  validate: (spec) =>
    typeof (spec as VendorQuote).price === "number" && (spec as VendorQuote).price < 0
      ? { ok: false, error: "vendorQuote.price must be zero or more.", expected: "price: 1200" }
      : { ok: true },
});

function VendorQuoteView({ spec, card, respond, answered }: CardRendererProps<VendorQuote>) {
  const decided = card.action?.type;
  const done = answered || decided != null;
  const answer = (type: "confirm" | "cancel") =>
    respond?.({ cardId: card.id, callId: card.callId, kind: "vendorQuote", type, value: type === "confirm" ? { accepted: spec.vendor } : undefined });
  const price = new Intl.NumberFormat("en-US", { style: "currency", currency: spec.currency ?? "USD" }).format(spec.price);

  return (
    <Card.Root interactive waiting={!done}>
      <Card.Header overline="Quote" title={spec.vendor} aside={<span className="sc-pill">{price}</span>} />
      {spec.recommendation ? <Card.Prompt>{spec.recommendation}</Card.Prompt> : null}
      {spec.terms?.length ? (
        <Card.Body as="ul" className="sc-list">
          {spec.terms.map((term, i) => (
            <li key={i}>{term}</li>
          ))}
        </Card.Body>
      ) : null}
      {done ? (
        <Card.Footnote tone={decided === "confirm" ? "positive" : decided === "cancel" ? "warning" : undefined}>
          {decided === "confirm" ? "Accepted." : decided === "cancel" ? "Declined." : "Answered."}
        </Card.Footnote>
      ) : (
        <Card.Actions>
          <button type="button" className="sc-btn sc-btn--primary" onClick={() => answer("confirm")}>
            Accept quote
          </button>
          <button type="button" className="sc-btn sc-btn--ghost" onClick={() => answer("cancel")}>
            Decline
          </button>
        </Card.Actions>
      )}
      <Card.Provenance tool="find_quotes" callId={card.callId} ms={840} spec={spec} />
    </Card.Root>
  );
}

/** Drawn instead of the kit's generic line once the quote's details expire from saved history. */
function VendorQuoteExpired({ card }: CardExpiredProps) {
  const decided = card.action?.type;
  return (
    <Card.Root className="sc-card--muted">
      <Card.Header overline="Quote" />
      <Card.Body as="p" className="sc-card__alt">
        {decided === "confirm"
          ? "You accepted this quote. Its details are no longer in saved history; ask for it again to see them."
          : decided === "cancel"
            ? "You declined this quote. Its details are no longer in saved history."
            : "This quote's details are no longer in saved history. Ask for a fresh quote."}
      </Card.Body>
    </Card.Root>
  );
}

export const vendorQuoteView = defineCardView(vendorQuote, VendorQuoteView, { expired: VendorQuoteExpired });

export const VENDOR_QUOTE_SAMPLE: VendorQuote = {
  kind: "vendorQuote",
  vendor: "Northwind Facilities",
  price: 18400,
  currency: "USD",
  terms: ["12-month contract, cancel with 60 days' notice", "Net 30 payment", "Weekly service, two technicians"],
  recommendation: "Cheapest of the three that covers weekend callouts.",
};
