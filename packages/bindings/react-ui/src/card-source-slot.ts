// What `Card.Root` reads to draw a bound card's foot line (card-source.tsx). Its own module, so the card primitives
// carry a context and nothing of the code that refreshes a card.

import { createContext, type ReactNode } from "react";

export type CardSourceSlot = { bar: ReactNode; refreshing: boolean };

/** Set by `CardRenderer` for every card it draws: the bound card's foot line, or `null` so a nested card draws none. */
export const CardSourceSlotContext = /* @__PURE__ */ createContext<CardSourceSlot | null>(null);
