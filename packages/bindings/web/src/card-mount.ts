// One card with no conversation around it: in a panel, a report, or a page of your own.

import type { AgentClient } from "@supersolutions/super-chat-client";
import { SURFACE_CARD_KIND, type Card, type CardAction, type CardPlacement, type CardSpec } from "@supersolutions/super-harness-core";
import { createEnvBase, makeEnv, mount, type CardOptions, type MountHandle } from "./host.js";
import { fallback } from "./mount.js";
import { cardView } from "./renderer.js";
import type { Env } from "./env.js";

export type MountCardOptions = CardOptions & {
  /** The card, or just what it says (`spec`). */
  card?: Card;
  spec?: CardSpec;
  /** Present for a card that asks something: what the person chose. Without it the card is read-only. */
  respond?: (action: Omit<CardAction, "at">) => void;
  answered?: boolean;
  /** The spec is still arriving. */
  partial?: boolean;
  placement?: CardPlacement;
  /** Needed for a surface card and for `cardSources: true`. */
  client?: AgentClient;
};

export function mountCard(container: HTMLElement, options: MountCardOptions): MountHandle<MountCardOptions> {
  return mount(container, options, (redraw) => {
    const base = createEnvBase(redraw);
    let env: Env;
    return {
      class: "sc-cardhost",
      options: (current) => {
        env = makeEnv(current.client as AgentClient, current, base);
      },
      follow: ({ client }) => client?.store.subscribe(redraw),
      changed: (before, next) => before.client !== next.client,
      draw: ({ card, spec, respond, answered, partial, placement, client }) => {
        const shown: Card | undefined = card ?? (spec ? { id: "card", spec } : undefined);
        if (!shown) return null;
        if ((shown.spec as { kind?: string }).kind === SURFACE_CARD_KIND && !client) return fallback(shown.spec);
        return cardView({ env, card: shown, respond, answered, partial, placement });
      },
    };
  });
}
