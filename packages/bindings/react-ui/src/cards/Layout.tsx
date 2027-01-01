"use client";

// The `layout` card: its children drawn in a stack or a grid, each through `CardRenderer`, so a child is drawn by
// whatever view its kind has (built-in or custom), streams on its own, and refreshes on its own if it is bound.
// The layout itself draws no frame: it is several cards placed together, not a card around cards.

import type { CSSProperties } from "react";
import type { LayoutCard } from "@supersolutions/super-harness-core";
import { CardRenderer, type CardRendererProps } from "../renderer-registry.js";
import { Card } from "./Card.js";

export function LayoutCardView({ spec, card, partial, placement }: CardRendererProps<LayoutCard>) {
  const columns = spec.arrange === "grid" ? (spec.columns === 3 ? 3 : 2) : 1;
  const children = Array.isArray(spec.children) ? spec.children : [];
  return (
    // Not `Card.Root`: a layout is not a card frame, and must not take one's padding or border at any width.
    <section className={`sc-layout sc-layout--${spec.arrange === "grid" ? "grid" : "stack"}`} aria-label={spec.title || undefined}>
      <Card.Header title={spec.title} />
      <Card.Body className="sc-layout__items" style={{ "--sc-layout-cols": columns } as CSSProperties}>
        {children.map((child, i) => (
          // Each cell is a query container, so a child card compacts on its own column's width, not the layout's.
          // A child has no id of its own; its place in the layout is stable, and a refreshed child is kept by it.
          <div key={i} className="sc-layout__cell">
            <CardRenderer
              card={{ id: `${card.id}/${i}`, spec: child, ...(card.callId ? { callId: card.callId } : {}) }}
              // Children arrive in order: only the last one can still be arriving.
              partial={Boolean(partial) && i === children.length - 1}
              {...(placement ? { placement } : {})}
            />
          </div>
        ))}
      </Card.Body>
    </section>
  );
}
