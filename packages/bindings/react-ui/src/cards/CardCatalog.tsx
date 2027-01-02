"use client";

// `CardCatalog`: every card kind the registry in force knows, each drawn live from a sample, beside the spec that
// produced it, with a replay of the card streaming in. For a host's own docs page or dev tools: register custom kinds
// the usual way (`CardRendererProvider`'s `cards`) and they appear here next to the built-ins, drawn by the same views
// a conversation uses.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { BUILTIN_CARDS, parsePartialJson, type CardAction, type CardKindDefinition, type CardSpec } from "@supersolutions/super-harness-core";
import { CardRenderer, CardSkeleton, useCardRegistry } from "../renderer-registry.js";

/** The catalog's own words. A dev tool's, so they are not in the kit's `Labels` table: pass `labels` to change them. */
export type CardCatalogLabels = {
  title: string;
  interactive: string;
  refreshable: string;
  custom: string;
  spec: string;
  replay: string;
  noSample: string;
  /** The heading over the kinds that only show something. */
  readOnly: string;
  /** The heading over the kinds that ask the person something. */
  asks: string;
};

const EN: CardCatalogLabels = {
  title: "Card kinds",
  interactive: "Interactive",
  refreshable: "Refreshable",
  custom: "Custom",
  spec: "Spec",
  replay: "Replay streaming",
  noSample: "No sample for this kind yet.",
  readOnly: "Show information",
  asks: "Ask the person",
};

/** The catalog in Traditional Chinese (Taiwan): `<CardCatalog labels={catalogLabelsZhTW} />`. */
export const catalogLabelsZhTW: CardCatalogLabels = {
  title: "卡片種類",
  interactive: "互動",
  refreshable: "可更新",
  custom: "自定義",
  spec: "Spec",
  replay: "重播串流",
  noSample: "這個種類還沒有範例。",
  readOnly: "呈現資訊",
  asks: "詢問使用者",
};

export type CardCatalogProps = {
  /** Its words. Default English; `catalogLabelsZhTW` for Traditional Chinese. */
  labels?: Partial<CardCatalogLabels>;
  /** A sample spec (or several) per kind. A kind without one is listed with its summary and no preview. */
  samples?: Readonly<Record<string, CardSpec | readonly CardSpec[]>>;
  /** Which kinds to show, in this order. Default: every kind in the registry, read-only ones first. */
  kinds?: readonly string[];
  /** Receives what the person does with an interactive sample. Without it, interactive samples are read-only. */
  respond?: (action: Omit<CardAction, "at">) => void;
  /** Show each sample's spec beside it. Default true. */
  showSpec?: boolean;
  /** Offer a replay of each sample streaming in. Default true. */
  replay?: boolean;
  /** The heading above the list. `null` for none. Default: the title in `labels`. */
  title?: ReactNode;
  /** Prefix of each kind's anchor id (`#card-table`). Default `"card-"`. */
  idPrefix?: string;
  className?: string;
};

let builtinKinds: ReadonlySet<string> | undefined;
const isBuiltin = (kind: string) => (builtinKinds ??= new Set(BUILTIN_CARDS.map((c) => c.kind))).has(kind);
const asList = (s: CardSpec | readonly CardSpec[] | undefined): readonly CardSpec[] => (s === undefined ? [] : Array.isArray(s) ? s : [s as CardSpec]);

export function CardCatalog({ labels: labelsProp, samples = {}, kinds, respond, showSpec = true, replay = true, title, idPrefix = "card-", className }: CardCatalogProps) {
  const registry = useCardRegistry();
  const labels = labelsProp ? { ...EN, ...labelsProp } : EN;
  const all = kinds ? kinds.map((k) => registry.get(k)).filter((d): d is CardKindDefinition => Boolean(d)) : registry.list();
  const groups: [string, CardKindDefinition[]][] = kinds
    ? [["", all]]
    : [
        [labels.readOnly, all.filter((d) => !d.interactive)],
        [labels.asks, all.filter((d) => d.interactive)],
      ];
  return (
    <div className={className ? `sc-catalog ${className}` : "sc-catalog"}>
      {title === null ? null : <h2 className="sc-catalog__title">{title ?? labels.title}</h2>}
      <nav className="sc-catalog__nav" aria-label={labels.title}>
        {all.map((d) => (
          <a key={d.kind} href={`#${idPrefix}${d.kind}`}>
            {d.kind}
          </a>
        ))}
      </nav>
      {groups.map(([heading, defs]) =>
        defs.length ? (
          <section key={heading || "all"} className="sc-catalog__group">
            {heading ? <h3 className="sc-catalog__group-title">{heading}</h3> : null}
            {defs.map((def) => (
              <CatalogEntry key={def.kind} labels={labels} def={def} samples={asList(samples[def.kind])} respond={respond} showSpec={showSpec} replay={replay} id={`${idPrefix}${def.kind}`} />
            ))}
          </section>
        ) : null,
      )}
    </div>
  );
}

function CatalogEntry({
  labels,
  def,
  samples,
  respond,
  showSpec,
  replay,
  id,
}: {
  labels: CardCatalogLabels;
  def: CardKindDefinition;
  samples: readonly CardSpec[];
  respond?: CardCatalogProps["respond"];
  showSpec: boolean;
  replay: boolean;
  id: string;
}) {
  return (
    <article id={id} className="sc-catalog__kind">
      <div className="sc-catalog__head">
        <span className="sc-catalog__name">{def.kind}</span>
        {def.interactive ? <span className="sc-pill sc-pill--info">{labels.interactive}</span> : null}
        {def.bindable ? <span className="sc-pill">{labels.refreshable}</span> : null}
        {isBuiltin(def.kind) ? null : <span className="sc-pill">{labels.custom}</span>}
      </div>
      <p className="sc-catalog__summary">{def.summary}</p>
      {samples.length ? (
        samples.map((spec, i) => <CatalogSample key={i} labels={labels} id={`${id}-${i}`} spec={spec} interactive={Boolean(def.interactive)} respond={respond} showSpec={showSpec} replay={replay} />)
      ) : (
        <p className="sc-muted sc-catalog__empty">{labels.noSample}</p>
      )}
    </article>
  );
}

/** How many frames a replay takes, whatever the spec's length: long enough to see, short enough to sit through. */
const REPLAY_FRAMES = 36;
const REPLAY_TICK_MS = 45;

function CatalogSample({
  labels,
  id,
  spec,
  interactive,
  respond,
  showSpec,
  replay,
}: {
  labels: CardCatalogLabels;
  id: string;
  spec: CardSpec;
  interactive: boolean;
  respond?: CardCatalogProps["respond"];
  showSpec: boolean;
  replay: boolean;
}) {
  const registry = useCardRegistry();
  // `undefined`: not replaying. Otherwise the frame on screen: a preview, or `null` while there is nothing to draw.
  const [frame, setFrame] = useState<CardSpec | null | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  useEffect(() => () => clearInterval(timer.current), []);

  const start = () => {
    clearInterval(timer.current);
    const text = JSON.stringify(spec);
    const step = Math.max(1, Math.ceil(text.length / REPLAY_FRAMES));
    let at = 0;
    setFrame(null);
    timer.current = setInterval(() => {
      at += step;
      if (at >= text.length) {
        clearInterval(timer.current);
        setFrame(undefined);
        return;
      }
      // What a streaming `visualize` call would draw from the arguments so far: the registry's own preview.
      setFrame(registry.partial(parsePartialJson(text.slice(0, at)).value) ?? null);
    }, REPLAY_TICK_MS);
  };

  const replaying = frame !== undefined;
  const card = { id, spec, ...(interactive ? { callId: id } : {}) };
  const preview = replaying ? (
    frame ? (
      <CardRenderer card={{ id, spec: frame }} partial />
    ) : (
      <CardSkeleton delayMs={0} />
    )
  ) : (
    <CardRenderer card={card} {...(interactive && respond ? { respond } : {})} />
  );
  return (
    <div className={showSpec ? "sc-catalog__sample sc-catalog__sample--split" : "sc-catalog__sample"}>
      {showSpec ? (
        <div className="sc-catalog__spec">
          <div className="sc-catalog__spec-label">{labels.spec}</div>
          <pre className="sc-pre sc-catalog__code" tabIndex={0}>
            {JSON.stringify(spec, null, 2)}
          </pre>
        </div>
      ) : null}
      <div className="sc-catalog__preview" aria-busy={replaying || undefined}>
        {preview}
        {replay ? (
          <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm sc-catalog__replay" onClick={start} disabled={replaying}>
            {labels.replay}
          </button>
        ) : null}
      </div>
    </div>
  );
}
