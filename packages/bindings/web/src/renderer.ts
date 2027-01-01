// Which view draws a card: the host's own for a kind, else the built-in one, else a plain fallback.

import { BUILTIN_CARDS, SURFACE_CARD_KIND, type Card, type CardPlacement, type CardSpec, type ToolLoadingHint } from "@supersolutions/super-harness-core";
import { h, view, type VNode } from "./dom.js";
import { header, type CardProps, type CardRender } from "./card.js";
import type { Env, Respond } from "./env.js";
import { callout, checklist, comparison, funnel, gauge, keyValue, progress, stats, table, timeline, tree } from "./cards/data.js";
import { chart, citations, code, diff, markdown, media } from "./cards/content.js";
import { choice, confirm, editReview, email, form } from "./cards/ask.js";
import { documentCard } from "./cards/document.js";
import { fallback, mounted } from "./mount.js";
import { surfaceCard } from "./surface.js";
import { bindable, boundCard } from "./source.js";
import { panelLine } from "./panel.js";

const layout = ({ env, spec, card, partial, placement }: CardProps<any>): VNode => {
  const grid = spec.arrange === "grid";
  const children: CardSpec[] = Array.isArray(spec.children) ? spec.children : [];
  return h(
    "section",
    { class: `sc-layout sc-layout--${grid ? "grid" : "stack"}`, "aria-label": spec.title || undefined },
    header(spec.title),
    h(
      "div",
      { class: "sc-card__body sc-layout__items", style: { "--sc-layout-cols": grid ? (spec.columns === 3 ? 3 : 2) : 1 } },
      children.map((child, i) =>
        h(
          "div",
          { class: "sc-layout__cell" },
          cardView({
            env,
            card: { id: `${card.id}/${i}`, spec: child, ...(card.callId ? { callId: card.callId } : {}) },
            partial: Boolean(partial) && i === children.length - 1,
            placement,
          }),
        ),
      ),
    ),
  );
};

const BUILTIN: Record<string, CardRender> = {
  table, stats, comparison, keyvalue: keyValue, tree, chart, funnel, gauge, timeline, progress, checklist, markdown,
  document: documentCard, callout, citations, code, diff, media, layout, choice, form, confirm, editreview: editReview, email,
  surface: surfaceCard,
};

const interactiveKinds = new Set(BUILTIN_CARDS.filter((c) => c.interactive).map((c) => c.kind as string));

export const isInteractive = (env: Env, kind: string | undefined): boolean => Boolean(kind) && (interactiveKinds.has(kind!) || env.registry.isInteractive(kind!));

/** One piece failing to draw shows a fallback in its place; the rest of the conversation stays. */
function guarded(draw: () => VNode, spec: unknown): VNode {
  try {
    return draw();
  } catch (error) {
    console.error("[super-chat] A card failed to render.", error);
    return fallback(spec);
  }
}

export type CardViewProps = {
  env: Env;
  card: Card;
  respond?: Respond;
  answered?: boolean;
  partial?: boolean;
  placement?: CardPlacement;
  key?: string | number;
};

/** Keep a view's identity when its neighbours change, without an element of its own around it. */
const keyed = (node: VNode, key: string | number): VNode => ({ ...node, props: { ...node.props, key } });

/** A card, or nothing: an interactive card is not shown half-written. */
export function cardView({ env, card, respond, answered, partial, placement, key }: CardViewProps): VNode | null {
  const kind = (card.spec as { kind?: string }).kind ?? "unknown";
  const id = key ?? card.id;
  if (partial && isInteractive(env, kind)) return null;
  // A card meant for the side panel leaves a line that reopens it. With no panel, or for a card that asks something,
  // it is drawn here as any other.
  if (card.placement === "panel" && (placement ?? "inline") === "inline" && env.panel && !isInteractive(env, kind) && !card.expired && !partial) {
    return panelLine({ key: `panel-line:${id}`, env, card, panel: env.panel });
  }
  if (card.expired) {
    return h(
      "div",
      { key: id, class: "sc-card sc-card--muted" },
      h("div", { class: "sc-muted" }, kind === SURFACE_CARD_KIND ? "This interface expired from saved history. Ask the agent to rebuild it." : "This result expired from saved history. Ask again to refresh it."),
    );
  }
  const draw = (shown: Card) => drawCard({ env, card: shown, respond, answered, partial, placement }, kind, id);
  if (!partial && bindable(env, card)) return boundCard({ key: `bound:${kind}:${id}`, env, card, draw: (shown) => draw(shown) ?? fallback(shown.spec) });
  return draw(card);
}

function drawCard({ env, card, respond, answered, partial, placement }: CardViewProps, kind: string, id: string | number): VNode | null {
  const props: CardProps<any> = { env, spec: card.spec, card, respond, answered, partial, placement };
  const custom = Object.hasOwn(env.renderers, kind) ? env.renderers[kind] : undefined;
  if (custom) return keyed(mounted({ ...props, mount: custom }), `${kind}:${id}`);
  const builtin = Object.hasOwn(BUILTIN, kind) ? BUILTIN[kind] : undefined;
  if (!builtin) return partial ? null : keyed(fallback(card.spec), id);
  return keyed(guarded(() => builtin(props), card.spec), id);
}

/** A placeholder while a slow result is prepared. It waits a moment so a fast one never flashes it. */
export const skeleton = view<{ env: Env; hint?: ToolLoadingHint; key?: string }, { show: boolean; timer?: ReturnType<typeof setTimeout> }>({
  state: () => ({ show: false }),
  render: ({ hint }, state) => {
    if (!state.show) return h("div", { hidden: true });
    const kind = hint?.kind ?? "generic";
    const count = Math.max(1, Math.min(10, hint?.count ?? 1));
    const lines = kind === "document" ? 4 : 2;
    const span = (style?: Record<string, string>) => h("span", { class: "sc-skeleton__surface", style });
    return h(
      "div",
      { class: `sc-card sc-skeleton sc-skeleton--${kind}`, style: hint?.aspectRatio ? { "--sc-skeleton-ratio": hint.aspectRatio } : undefined, role: "status", "aria-busy": true, "aria-live": "polite" },
      h("div", { class: "sc-skeleton__label" }, h("span", { class: "sc-spinner", "aria-hidden": true }), h("span", null, `${hint?.label ?? "Preparing result"}…`)),
      kind === "media"
        ? h("div", { class: `sc-skeleton__media${count === 1 ? " sc-skeleton__media--single" : ""}`, "aria-hidden": true }, Array.from({ length: count }, () => h("div", { class: "sc-skeleton__surface sc-skeleton__mediaitem" })))
        : kind === "chart"
          ? h("div", { class: "sc-skeleton__surface sc-skeleton__chart", "aria-hidden": true }, ["34%", "62%", "48%", "78%", "57%"].map((height) => h("span", { style: { height } })))
          : kind === "table"
            ? h("div", { class: "sc-skeleton__table", "aria-hidden": true }, Array.from({ length: 4 }, () => h("div", { class: "sc-skeleton__tablerow" }, span(), span(), span())))
            : h(
                "div",
                { class: "sc-skeleton__body", "aria-hidden": true },
                h("div", { class: "sc-skeleton__bar sc-skeleton__bar--title" }),
                Array.from({ length: lines }, (_, i) => h("div", { class: "sc-skeleton__bar", style: i === lines - 1 ? { width: "72%" } : undefined })),
              ),
    );
  },
  effect: (_el, _props, state, api) => {
    state.timer ??= setTimeout(() => {
      state.show = true;
      api.redraw();
    }, 200);
  },
  destroy: (state) => clearTimeout(state.timer),
});

