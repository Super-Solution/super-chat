// `defineCardView`: a card kind and the view that draws it, in one place.
//
// Core's `defineCardKind` says what the model may send and what is accepted; this pairs it with the React view, so a
// custom card is one definition a host registers twice from (the kind with the client's `CardRegistry`, the view with
// `CardRendererProvider`) instead of two lists that drift apart.

import { defineCardKind, type CardKindDefinition, type CardKindInput, type CardSpec } from "@supersolutions/super-harness-core";
import type { ComponentType } from "react";
import type { CardExpiredProps, CardRendererProps, CardView } from "../renderer-registry.js";

export type DefineCardViewOptions = {
  /**
   * Draw the card yourself once its payload expired from saved history. Left out, the kit draws its generic line
   * ("This result expired from saved history…") and the view is never called for an expired card. The component gets
   * the card as it survived: `card.spec` holds only the kind, `card.action` still holds the user's answer.
   */
  expired?: ComponentType<CardExpiredProps>;
};

/**
 * Pairs a card kind with its view.
 *
 * ```tsx
 * const quote = defineCardKind({ kind: "quote", summary: "…", schema: { … } });
 * export const quoteView = defineCardView(quote, QuoteView, { expired: QuoteExpired });
 *
 * new CardRegistry([...BUILTIN_CARDS, quoteView.definition]);                          // the client
 * <CardRendererProvider renderers={BUILTIN_RENDERERS} cards={[quoteView]}>…           // the UI
 * ```
 *
 * The definition goes through `defineCardKind` (idempotent), so the schema's types are enforced whichever way the
 * kind was written.
 */
export function defineCardView<S extends CardSpec = CardSpec>(
  kind: CardKindDefinition | CardKindInput,
  Renderer: ComponentType<CardRendererProps<S>>,
  options: DefineCardViewOptions = {},
): CardView {
  const definition = defineCardKind(kind);
  return Object.freeze({
    kind: definition.kind,
    definition,
    // Erased to the map's type, as BUILTIN_RENDERERS is: the check against `S` happened at this call.
    Renderer: Renderer as unknown as CardView["Renderer"],
    ...(options.expired ? { Expired: options.expired } : {}),
  });
}
