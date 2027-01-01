"use client";

// The renderer half of the card system.
//
// `CardRenderer` looks a kind up in this registry. The unknown-kind path is a
// readable fallback, never a silent drop — a card that renders as raw JSON is a
// bug you can see, whereas a card that vanishes is a bug you find in a support
// ticket three weeks later.

import {
  Component,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type ReactNode,
} from "react";
import { BUILTIN_CARDS, CardRegistry, SURFACE_CARD_KIND, type Card, type CardAction, type CardKindDefinition, type CardPlacement, type CardSpec, type ToolLoadingHint } from "@supersolutions/super-harness-core";
import { useOptionalAgentClient } from "@supersolutions/super-chat-react";
import { PanelCardLine, useOptionalChatPanel } from "./panel.js";
import { CardSourceBar, useCardSourceBinding, useTimedRefresh } from "./card-source.js";
import { CardSourceSlotContext, type CardSourceSlot } from "./card-source-slot.js";

export type CardRendererProps<S extends CardSpec = CardSpec> = {
  spec: S;
  card: Card;
  /** Present for interactive cards; absent means the card is read-only. */
  respond?: (action: Omit<CardAction, "at">) => void;
  /** True once the card has been answered — controls disable it. */
  answered?: boolean;
  /**
   * The spec is still streaming in: valid, but more is coming. Renderers
   * should hide what would act on the incomplete data (copy, download, sort)
   * and show the rest as it lands. Never set for an interactive card.
   */
  partial?: boolean;
  /**
   * Where this renderer is drawing the card: `inline` in the chat (the default), `panel` in the
   * side panel, `document` inside a document block. Use it to adapt chrome and size.
   */
  placement?: CardPlacement;
};

// What a host that names no registry gets: the built-in kinds. Built on first use, not when the
// module loads: a statement that runs at load cannot be dropped by a bundler, and this one holds
// every built-in card definition, so a page that imports one component would carry them all.
let defaultRegistry: CardRegistry | undefined;
const getDefaultRegistry = (): CardRegistry => (defaultRegistry ??= new CardRegistry(BUILTIN_CARDS));
let builtinInteractive: ReadonlySet<string> | undefined;
const getBuiltinInteractive = (): ReadonlySet<string> =>
  (builtinInteractive ??= new Set(BUILTIN_CARDS.filter((c) => c.interactive).map((c) => c.kind)));

const CardRegistryContext = /* @__PURE__ */ createContext<CardRegistry | null>(null);

/** The registry in force: the nearest provider's, then the client's, then the built-ins. */
export function useCardRegistry(): CardRegistry {
  const provided = useContext(CardRegistryContext);
  const client = useOptionalAgentClient();
  return provided ?? client?.getConfig().cards ?? getDefaultRegistry();
}

/**
 * Whether a kind asks the user something, as its registration says, so a plugin's
 * interactive kind behaves like a built-in one. Built-in kinds count even under a
 * registry that omits them: a partial spec must never put a half-received question
 * in front of the user, whichever registry a host happened to pass.
 */
export function useInteractiveKinds(): (kind: string | undefined) => boolean {
  const registry = useCardRegistry();
  return useMemo(() => (kind) => Boolean(kind) && (getBuiltinInteractive().has(kind!) || registry.isInteractive(kind!)), [registry]);
}

export type CardRendererMap = Record<string, ComponentType<CardRendererProps<never>>>;

/**
 * What a view's own expired state is drawn with. The card's payload was trimmed out of saved history, so `card.spec`
 * holds only its `kind`; `card.action`, the user's answer, survives, so an answered card can still say what was chosen.
 */
export type CardExpiredProps = {
  card: Card;
  kind: string;
  placement?: CardPlacement;
};

/**
 * A card kind and the view that draws it, made by `defineCardView`. Hand it to `CardRendererProvider`'s `cards`, and
 * its `definition` to the client's `CardRegistry`, and the kind is complete: validated, rendered and, if the view
 * asks for it, drawn expired its own way.
 */
export type CardView = {
  readonly kind: string;
  /** The kind's definition, schema types enforced (it has been through `defineCardKind`). */
  readonly definition: CardKindDefinition;
  /** The view. Typed for any spec here, so views of different kinds sit in one list; `defineCardView` checked it against its own. */
  readonly Renderer: ComponentType<CardRendererProps<never>>;
  /** Draws the card once it expired from saved history, in place of the kit's generic line. */
  readonly Expired?: ComponentType<CardExpiredProps>;
};

const RendererContext = /* @__PURE__ */ createContext<CardRendererMap>({});
const ExpiredContext = /* @__PURE__ */ createContext<Record<string, ComponentType<CardExpiredProps>>>({});

// Bundlers replace `process.env.NODE_ENV`; unbundled in a browser there is no `process`, and that counts as production.
declare const process: { env: { NODE_ENV?: string } };
const isDev = (): boolean => {
  try {
    return process.env.NODE_ENV !== "production";
  } catch {
    return false;
  }
};

/** Kinds already warned about, per registry, so a provider that remounts (or several) says it once without one registry silencing another. */
const warnedUnrendered = /* @__PURE__ */ new WeakMap<object, Set<string>>();

/**
 * In development, warns once per kind about registered kinds with no renderer. Returns the kinds it warned about.
 * Exported for tests; `CardRendererProvider` calls it when it mounts.
 */
export function warnUnrenderedKinds(registry: Pick<CardRegistry, "list">, renderers: CardRendererMap): string[] {
  if (!isDev()) return [];
  let warned = warnedUnrendered.get(registry);
  if (!warned) warnedUnrendered.set(registry, (warned = new Set()));
  const seen = warned;
  const missing = registry
    .list()
    .map((k) => k.kind)
    .filter((kind) => !Object.hasOwn(renderers, kind) && !seen.has(kind));
  if (!missing.length) return missing;
  for (const kind of missing) seen.add(kind);
  console.warn(
    `[super-chat] No renderer is registered for card kind${missing.length > 1 ? "s" : ""} ${missing.map((k) => `"${k}"`).join(", ")}. ` +
      "The model can send these cards and they would show as a fallback. Register renderers with CardRendererProvider.",
  );
  return missing;
}

/**
 * Names the registered kinds this provider has no renderer for when it mounts: a missing renderer otherwise shows up
 * only when the model first sends that card. Nested providers add to one another, so only the innermost one in a
 * branch checks; an outer one would report kinds its child supplies.
 */
function useUnrenderedKindsWarning(renderers: CardRendererMap, registry: CardRegistry, nested: { current: number } | null) {
  // How many providers below are mounted. A count, undone on unmount, so a child that goes away hands the check back.
  const own = useRef(0);
  useEffect(() => {
    // Effects run child first: by now any provider below has marked this one.
    if (nested) nested.current++;
    if (own.current === 0) warnUnrenderedKinds(registry, renderers);
    return () => {
      if (nested) nested.current--;
    };
  }, [renderers, registry, nested]);
  return own;
}

const NestedProviderContext = /* @__PURE__ */ createContext<{ current: number } | null>(null);

const NO_RENDERERS: CardRendererMap = {};
const NO_VIEWS: readonly CardView[] = [];

/** The same array back while its items are the same, so `cards={[quoteView]}` written inline does not rebuild the registry on every render. */
function useSameItems<T>(items: readonly T[]): readonly T[] {
  const last = useRef(items);
  if (last.current !== items && (last.current.length !== items.length || items.some((item, i) => item !== last.current[i]))) {
    last.current = items;
  }
  return last.current;
}

export function CardRendererProvider({
  renderers = NO_RENDERERS,
  cards: cardsProp = NO_VIEWS,
  registry,
  children,
}: {
  /** Renderers by kind, such as `BUILTIN_RENDERERS`. Added to the ones a provider above supplies. */
  renderers?: CardRendererMap;
  /**
   * Custom kinds made with `defineCardView`: each adds its renderer, its expired view if it has one, and its
   * definition to the registry this provider's cards are checked against (so an interactive custom kind is treated
   * as one). A view here wins over a renderer of the same kind in `renderers`.
   */
  cards?: readonly CardView[];
  /** The registry these kinds were registered in. Defaults to the client's. */
  registry?: CardRegistry;
  children: ReactNode;
}) {
  const cards = useSameItems(cardsProp);
  const inherited = useContext(RendererContext);
  const inheritedExpired = useContext(ExpiredContext);
  const inheritedRegistry = useCardRegistry();
  const value = useMemo(() => {
    const out: CardRendererMap = { ...inherited, ...renderers };
    for (const view of cards) out[view.kind] = view.Renderer;
    return out;
  }, [inherited, renderers, cards]);
  const expired = useMemo(() => {
    if (!cards.some((v) => v.Expired)) return inheritedExpired;
    const out = { ...inheritedExpired };
    for (const view of cards) if (view.Expired) out[view.kind] = view.Expired;
    return out;
  }, [inheritedExpired, cards]);
  // The views' kinds join the registry in force, unless a host registered them there already.
  const base = registry ?? inheritedRegistry;
  const effectiveRegistry = useMemo(() => {
    const missing = cards.filter((v) => base.get(v.kind) !== v.definition);
    return missing.length ? new CardRegistry([...base.list(), ...missing.map((v) => v.definition)]) : base;
  }, [base, cards]);
  const marker = useUnrenderedKindsWarning(value, effectiveRegistry, useContext(NestedProviderContext));
  const tree = (
    <NestedProviderContext.Provider value={marker}>
      <RendererContext.Provider value={value}>
        <ExpiredContext.Provider value={expired}>{children}</ExpiredContext.Provider>
      </RendererContext.Provider>
    </NestedProviderContext.Provider>
  );
  return effectiveRegistry !== inheritedRegistry ? <CardRegistryContext.Provider value={effectiveRegistry}>{tree}</CardRegistryContext.Provider> : tree;
}

export function useCardRenderers(): CardRendererMap {
  return useContext(RendererContext);
}

/**
 * Isolates a render failure to one card.
 *
 * A malformed payload, a degenerate chart, a card component that throws — any
 * of them would otherwise blank the whole thread. Here the rest of the
 * conversation keeps rendering and the failure is stated inline.
 */
export class CardBoundary extends Component<{
  children: ReactNode;
  /** Names the card for the reader, such as "The revenue table". Never pass the card's kind. */
  label?: string;
  /** The card's kind, for the console message only. */
  kind?: string;
  /** The card's spec, whose own `alt` text or title the fallback shows. */
  spec?: unknown;
}, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  // The error is for the developer. The reader only learns that this card is missing.
  override componentDidCatch(error: unknown) {
    const name = this.props.label ?? (this.props.kind ? `The "${this.props.kind}" card` : "A card");
    console.error(`[super-chat] ${name} failed to render.`, error);
  }

  override render() {
    if (this.state.failed) return <CardFallback spec={this.props.spec} {...(this.props.label ? { label: this.props.label } : {})} />;
    return this.props.children;
  }
}

const textField = (spec: unknown, key: "alt" | "title"): string | undefined => {
  const value = spec && typeof spec === "object" ? (spec as Record<string, unknown>)[key] : undefined;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
};

/**
 * What the reader sees in place of a card that cannot be drawn: the card's own `alt`
 * text when it has one, else a line naming it by its title. Never its kind, an error or
 * its JSON. Matches the plugin host's `PluginCardFallback`.
 */
function CardFallback({ spec, label }: { spec?: unknown; label?: string }) {
  const alt = textField(spec, "alt");
  const title = textField(spec, "title");
  if (alt) {
    return (
      <figure className="sc-card sc-card--fallback">
        {title ? <figcaption className="sc-card__title">{title}</figcaption> : null}
        <p className="sc-card__alt">{alt}</p>
        <p className="sc-muted sc-card__footnote">Shown as text because this card couldn’t load.</p>
      </figure>
    );
  }
  return (
    <div className="sc-card sc-card--fallback" role="note">
      <strong>{label ? `${label} couldn’t load.` : title ? `“${title}” couldn’t load.` : "This card couldn’t load."}</strong>
    </div>
  );
}

/** A finished card this host has no renderer for: a plain fallback for the reader, the details for the developer. */
function UnrenderedCard({ kind, spec }: { kind: string; spec: unknown }) {
  useEffect(() => {
    console.warn(`[super-chat] No renderer is registered for card kind "${kind}". Register one with CardRendererProvider.`, spec);
  }, [kind, spec]);
  return <CardFallback spec={spec} />;
}

/**
 * Placeholder for a card whose data has not arrived.
 *
 * Deliberately delayed: a skeleton that appears for 80ms and vanishes is worse
 * than no skeleton at all, so it waits before showing itself. Hosts render this
 * directly — a card with no spec yet has no kind to dispatch on.
 */
export type CardSkeletonProps = {
  lines?: number;
  hint?: ToolLoadingHint;
  /** Primarily useful in a component catalogue; live output should keep the anti-flicker default. */
  delayMs?: number;
};

export function CardSkeleton({ lines = 2, hint, delayMs = 200 }: CardSkeletonProps) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), delayMs);
    return () => clearTimeout(t);
  }, [delayMs]);

  if (!show) return null;
  const kind = hint?.kind ?? "generic";
  const label = hint?.label ?? "Preparing result";
  const count = Math.max(1, Math.min(10, hint?.count ?? 1));
  const bodyLines = kind === "document" ? Math.max(lines, 4) : lines;
  const style = hint?.aspectRatio
    ? ({ "--sc-skeleton-ratio": hint.aspectRatio } as CSSProperties)
    : undefined;

  return (
    <div className={`sc-card sc-skeleton sc-skeleton--${kind}`} style={style} role="status" aria-busy="true" aria-live="polite">
      <div className="sc-skeleton__label">
        <span className="sc-spinner" aria-hidden />
        <span>{label}…</span>
      </div>
      {kind === "media" ? (
        <div className={`sc-skeleton__media${count === 1 ? " sc-skeleton__media--single" : ""}`} aria-hidden>
          {Array.from({ length: count }, (_, i) => <div key={i} className="sc-skeleton__surface sc-skeleton__mediaitem" />)}
        </div>
      ) : kind === "chart" ? (
        <div className="sc-skeleton__surface sc-skeleton__chart" aria-hidden>
          <span style={{ height: "34%" }} /><span style={{ height: "62%" }} /><span style={{ height: "48%" }} /><span style={{ height: "78%" }} /><span style={{ height: "57%" }} />
        </div>
      ) : kind === "table" ? (
        <div className="sc-skeleton__table" aria-hidden>
          {Array.from({ length: 4 }, (_, row) => (
            <div key={row} className="sc-skeleton__tablerow">
              <span className="sc-skeleton__surface" />
              <span className="sc-skeleton__surface" />
              <span className="sc-skeleton__surface" />
            </div>
          ))}
        </div>
      ) : (
        <div className="sc-skeleton__body" aria-hidden>
          <div className="sc-skeleton__bar sc-skeleton__bar--title" />
          {Array.from({ length: bodyLines }, (_, i) => (
            <div key={i} className="sc-skeleton__bar" style={i === bodyLines - 1 ? { width: "72%" } : undefined} />
          ))}
        </div>
      )}
    </div>
  );
}

export function CardRenderer({
  card,
  respond,
  answered,
  partial,
  placement = "inline",
}: {
  card: Card;
  respond?: CardRendererProps["respond"];
  answered?: boolean;
  partial?: boolean;
  /** Where the card is being drawn. Default `inline`; `ChatPanel` passes `panel`. */
  placement?: CardPlacement;
}) {
  const renderers = useCardRenderers();
  const expiredViews = useContext(ExpiredContext);
  const isInteractive = useInteractiveKinds();
  const panel = useOptionalChatPanel();
  const kind = (card.spec as { kind?: string }).kind ?? "unknown";

  if (partial && isInteractive(kind)) return null;

  // A card meant for the side panel leaves a line in the chat that reopens it. With no panel, or
  // for a card that asks the user something, it is drawn here as any other card.
  if (card.placement === "panel" && placement === "inline" && panel && !isInteractive(kind) && !card.expired && !partial) {
    return <PanelCardLine card={card} />;
  }

  if (card.expired) {
    // A view that draws its own expired state gets the card as it survived: its kind and the user's answer.
    const Expired = Object.hasOwn(expiredViews, kind) ? expiredViews[kind] : undefined;
    if (Expired) {
      return (
        <CardBoundary kind={kind} spec={card.spec}>
          <Expired card={card} kind={kind} placement={placement} />
        </CardBoundary>
      );
    }
    // Large card payloads are trimmed out of persisted history. Say so — an
    // empty shell reads as a broken app.
    return (
      <div className="sc-card sc-card--muted">
        <div className="sc-muted">
          {kind === SURFACE_CARD_KIND
            ? "This interface expired from saved history. Ask the agent to rebuild it."
            : "This result expired from saved history. Ask again to refresh it."}
        </div>
      </div>
    );
  }

  // `kind` comes from the model: "constructor" or "__proto__" must not find the map's own members.
  const Renderer = Object.hasOwn(renderers, kind) ? renderers[kind] : undefined;
  if (!Renderer) {
    // The fallback is for a finished card; a half-received one stays a skeleton's business.
    if (partial) return null;
    return <UnrenderedCard kind={kind} spec={card.spec} />;
  }

  if (partial) {
    // No `respond`: nothing on a card that is still arriving may be acted on, and it is never refreshed.
    return (
      <CardBoundary kind={kind} spec={card.spec}>
        <CardSourceSlotContext.Provider value={null}>
          <Renderer spec={card.spec as never} card={card} partial placement={placement} />
        </CardSourceSlotContext.Provider>
      </CardBoundary>
    );
  }

  return <DrawnCard Renderer={Renderer} card={card} kind={kind} respond={respond} answered={answered} placement={placement} />;
}

/**
 * A finished card, and its binding when it has a `source`: the refreshed spec in place of the reply's, the refresh
 * line `Card.Root` draws at its foot, and the timer of a source that refreshes itself.
 */
function DrawnCard({
  Renderer,
  card,
  kind,
  respond,
  answered,
  placement,
}: {
  Renderer: ComponentType<CardRendererProps<never>>;
  card: Card;
  kind: string;
  respond?: CardRendererProps["respond"];
  answered?: boolean;
  placement: CardPlacement;
}) {
  const registry = useCardRegistry();
  const binding = useCardSourceBinding(card, registry);
  const target = useRef<HTMLDivElement>(null);
  useTimedRefresh(binding, target);
  const shown = binding && binding.spec !== card.spec ? { ...card, spec: binding.spec } : card;
  const slot: CardSourceSlot | null = binding ? { bar: <CardSourceBar binding={binding} />, refreshing: binding.state.status === "loading" } : null;
  const view = <Renderer spec={shown.spec as never} card={shown} respond={respond} answered={answered} placement={placement} />;
  return (
    <CardBoundary kind={kind} spec={shown.spec}>
      <CardSourceSlotContext.Provider value={slot}>
        {binding ? (
          <div ref={target} className="sc-bound">
            {view}
          </div>
        ) : (
          view
        )}
      </CardSourceSlotContext.Provider>
    </CardBoundary>
  );
}
