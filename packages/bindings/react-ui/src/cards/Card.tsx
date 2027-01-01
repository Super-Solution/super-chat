"use client";

// Card primitives: the parts every card renderer is built from.
//
// The 24 built-in renderers are assembled from these, so a host's own card drawn with them sits in
// the same frame, spacing and type as a built-in one, and picks up whatever a theme does to cards.
// Each part renders exactly the markup the built-ins always had (`sc-card`, `sc-card__title`,
// `sc-card__actions`, …): moving a renderer onto the primitives changes nothing on screen.
//
//   <Card.Root>                     the frame; `interactive` while it asks the user something
//     <Card.Header title=… />       title, with an optional overline above and an aside beside it
//     <Card.Prompt>…</Card.Prompt>  the question an interactive card asks
//     <Card.Body>…</Card.Body>      the card's own content
//     <Card.Caption>…</Card.Caption>
//     <Card.Actions>…</Card.Actions>
//     <Card.Footnote>…</Card.Footnote>  what became of an answered card
//     <Card.Provenance … />         which tool made it, how long it took, what it costs in context
//   </Card.Root>

import { createElement, forwardRef, useContext, type FormEventHandler, type HTMLAttributes, type ReactNode } from "react";
import { CardSourceSlotContext } from "../card-source-slot.js";
import type { CardSpec, CardTone } from "@supersolutions/super-harness-core";
import { formatValue } from "@supersolutions/super-chat-ui-core";
import { useLabels } from "../labels.js";
import { useCardRegistry } from "../renderer-registry.js";
import { useFormatOptions } from "./FormattedValue.js";

const join = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(" ");

export type CardRootProps = Omit<HTMLAttributes<HTMLElement>, "onSubmit"> & {
  /** The element the frame is. `form` for a card whose controls submit together. Default `div`. */
  as?: "div" | "form" | "section" | "article" | "figure";
  /** The card asks the user something: a stronger border, and the turn's color while `waiting`. */
  interactive?: boolean;
  /** An interactive card still waiting for its answer. Ignored on a read-only card. */
  waiting?: boolean;
  /** An action that cannot be undone: the frame takes the negative tone. */
  danger?: boolean;
  /** Used when `as="form"`. */
  onSubmit?: FormEventHandler<HTMLFormElement>;
  children?: ReactNode;
};

/** The card's frame: surface, border, padding and the container its parts measure themselves against. */
// forwardRef rather than a `ref` prop: React 18 hosts are supported, and there a function component never sees `ref`.
const CardRoot = /* @__PURE__ */ forwardRef<HTMLElement, CardRootProps>(function CardRoot(
  { as = "div", interactive, waiting, danger, className, children, ...rest },
  ref,
) {
  // Class first and `data-waiting` next, then whatever the caller passed: the order the built-ins always wrote.
  const props: Record<string, unknown> = {
    className: join("sc-card", interactive && "sc-card--interactive", className, danger && "sc-card--danger"),
  };
  if (interactive) props["data-waiting"] = waiting ? "" : undefined;
  Object.assign(props, rest);
  props["ref"] = ref;
  // A card bound to a tool (`source`) gets its refresh line last in the frame, whichever view drew it.
  const slot = useContext(CardSourceSlotContext);
  if (!slot) return createElement(as, props, children);
  props["data-refreshing"] = slot.refreshing ? "" : undefined;
  return createElement(as, props, children, slot.bar);
});

export type CardHeaderProps = {
  /** The card's title. Nothing is drawn for an empty one unless there is an `aside`. */
  title?: ReactNode;
  /** A short line above the title: what kind of thing this is ("Quote", "Invoice"). */
  overline?: ReactNode;
  /**
   * Drawn at the end of the title row: a count, a status pill. Passing it (even as `null`) lays the header out as
   * a row, so the row keeps its place while the aside is hidden, as a count does while its list is still arriving.
   */
  aside?: ReactNode;
  /** The title's element. `span` inside a row reads as one line to a screen reader. Default `div`. */
  titleAs?: "div" | "span";
};

/** Title, overline and aside. */
function CardHeader({ title, overline, aside, titleAs = "div" }: CardHeaderProps) {
  const hasTitle = title !== undefined && title !== null && title !== false && title !== "";
  const titleNode = hasTitle ? createElement(titleAs, { className: "sc-card__title" }, title) : null;
  const over = overline !== undefined && overline !== null && overline !== false && overline !== "" ? <div className="sc-card__overline">{overline}</div> : null;
  if (aside === undefined) {
    return over ? <>{over}{titleNode}</> : titleNode;
  }
  return (
    <>
      {over}
      <div className="sc-card__head">
        {titleNode ?? <span />}
        {aside}
      </div>
    </>
  );
}

export type CardBodyProps = HTMLAttributes<HTMLElement> & {
  /** The body's element: `dl` for label/value pairs, `ol`/`ul` for lists. Default `div`. */
  as?: "div" | "dl" | "ol" | "ul" | "section" | "figure" | "p";
  children?: ReactNode;
};

/**
 * The card's own content. Carries `sc-card__body` as a styling hook and adds no box of its own, so a body
 * with its own layout class (`sc-stats`, `sc-kv`) is laid out by that class alone.
 */
const CardBody = /* @__PURE__ */ forwardRef<HTMLElement, CardBodyProps>(function CardBody({ as = "div", className, children, ...rest }, ref) {
  return createElement(as, { className: join("sc-card__body", className), ...rest, ref }, children);
});

/** The question an interactive card asks, under its title. */
function CardPrompt({ children }: { children?: ReactNode }) {
  return <p className="sc-card__prompt">{children}</p>;
}

export type CardActionsRowProps = {
  /**
   * Utilities (Copy, Download) rather than the card's answer: with a mouse they wait until the card is hovered
   * or focused. Never on an interactive card's decision buttons.
   */
  aux?: boolean;
  className?: string;
  children?: ReactNode;
};

/** A row of buttons at the foot of the card. */
function CardActionsRow({ aux, className, children }: CardActionsRowProps) {
  return <div className={join("sc-card__actions", aux && "sc-card__actions--aux", className)}>{children}</div>;
}

/** A muted line under the body: units, a source, how the numbers were cut. */
function CardCaption({ children }: { children?: ReactNode }) {
  return <div className="sc-muted sc-card__caption">{children}</div>;
}

/** What became of an answered card ("Confirmed.", "Skipped."). Muted unless a `tone` says how it went. */
function CardFootnote({ tone, children }: { tone?: CardTone; children?: ReactNode }) {
  return <div className={tone && tone !== "neutral" ? `sc-card__footnote sc-tone--${tone}` : "sc-muted sc-card__footnote"}>{children}</div>;
}

export type CardProvenanceProps = {
  /** The tool that produced the card (the `tool-call`'s name). */
  tool?: string;
  /** The tool call's id. Shown as a tooltip on the tool's name, not as text. */
  callId?: string;
  /** How long the tool took (the `tool-result`'s `ms`). */
  ms?: number;
  /** What the card costs in context. Left out, it is estimated from `spec` by its kind's `estimateTokens`. */
  tokens?: number;
  /** The card's spec, for the token estimate. */
  spec?: CardSpec;
};

/**
 * Where a card came from: the tool, its run time and its weight in context. Optional on any card; the data is
 * already in the run (`tool-call` and `tool-result` events), so it costs nothing to show when a host wants it.
 * Draws nothing when it knows nothing.
 */
function CardProvenance({ tool, callId, ms, tokens, spec }: CardProvenanceProps) {
  const labels = useLabels();
  const registry = useCardRegistry();
  const formatOptions = useFormatOptions();
  const kind = spec && typeof (spec as { kind?: unknown }).kind === "string" ? (spec as { kind: string }).kind : undefined;
  const estimate = tokens ?? (kind && spec ? registry.estimateTokens(spec) : undefined);
  const parts: ReactNode[] = [];
  if (tool) parts.push(<span key="tool" className="sc-mono" title={callId}>{tool}</span>);
  if (typeof ms === "number" && Number.isFinite(ms)) parts.push(<span key="ms">{formatValue(ms, "duration", formatOptions)}</span>);
  if (typeof estimate === "number" && Number.isFinite(estimate)) parts.push(<span key="tokens">{labels.cardTokens(Math.round(estimate))}</span>);
  if (!parts.length) return null;
  return (
    <div className="sc-muted sc-card__provenance" aria-label={labels.cardProvenance} role="note">
      {parts.flatMap((part, i) => (i ? [<span key={`s${i}`} aria-hidden> · </span>, part] : [part]))}
    </div>
  );
}

/**
 * The card primitives. `Card.Root` is the frame; the rest are its parts. Every built-in renderer is drawn with
 * them, so a custom card built the same way looks like a built-in one.
 */
export const Card = {
  Root: CardRoot,
  Header: CardHeader,
  Prompt: CardPrompt,
  Body: CardBody,
  Caption: CardCaption,
  Actions: CardActionsRow,
  Footnote: CardFootnote,
  Provenance: CardProvenance,
};

export { CardRoot, CardHeader, CardPrompt, CardBody, CardCaption, CardActionsRow, CardFootnote, CardProvenance };
