"use client";

import { useState } from "react";
import { type CardAction, type CardSpec } from "@supersolutions/super-harness-core";
import { BUILTIN_RENDERERS, CardCatalog, CardRenderer, CardRendererProvider, CardSourceProvider } from "@supersolutions/super-chat-ui";
import { PanelHeader, SpecSplit } from "@/components/Shell";
import { CARD_SAMPLES } from "@/agent/card-samples";
import { BOUND_CHART, BOUND_LAYOUT, REFUSED_SOURCE, cardSourceCheck, cardSourceRunner } from "@/agent/card-sources";
import { VENDOR_QUOTE_SAMPLE, vendorQuoteView } from "@/agent/custom-card";

// What the validator says to a model that sent the price as text: the error it reads and fixes on its next step.
const BAD_QUOTE = { kind: "vendorQuote", vendor: "Northwind Facilities", price: "18k" };
const CUSTOM_CARDS = [vendorQuoteView];
const SAMPLES: Record<string, CardSpec> = { ...CARD_SAMPLES, [vendorQuoteView.kind]: VENDOR_QUOTE_SAMPLE as CardSpec };

export default function CardsPanel() {
  const [log, setLog] = useState<string[]>([]);
  const respond = (action: Omit<CardAction, "at">) =>
    setLog((l) => [`${action.kind}.${action.type} → ${JSON.stringify(action.value ?? null)}`, ...l].slice(0, 5));

  return (
    <CardSourceProvider run={cardSourceRunner} check={cardSourceCheck}>
      <CardRendererProvider renderers={BUILTIN_RENDERERS} cards={CUSTOM_CARDS}>
        <div className="dev__page">
          <PanelHeader title="Agent cards">
            A card is a structured tool output the host renders as UI. Two ways one appears: a domain tool attaches it to
            its result, or the agent calls <code className="sc-mono">visualize</code> and picks a presentation itself —
            which is what makes it visually flexible rather than limited to what someone pre-built. Each kind below is
            shown with the exact spec that produced it.
          </PanelHeader>

          <section className="dev__section" style={{ marginTop: 0 }}>
            <h2 className="dev__section-title">How the agent chooses</h2>
            <p className="dev__section-note">
              The model never sees this page. It sees the one-line summary under each name below, embedded in the{" "}
              <code className="sc-mono">visualize</code> tool description — so those summaries, not the schemas, are what
              actually steer the choice. Kinds are registered with their validator and renderer together; a test asserts
              the two sets match exactly, so a card can never validate with nowhere to render.
            </p>
          </section>

          <section id="refresh" className="dev__section">
            <h2 className="dev__section-title">Cards that refresh without the model</h2>
            <p className="dev__section-note">
              A table, stats or chart card may name a <code className="sc-mono">source</code>: a read tool and its input.
              Refresh calls that tool again and swaps in the new data. The reply is not rewritten and the model is not told;
              the card says it was updated after the reply. Only tools that read, granted by the run&apos;s presets with
              deny applied last, and no card refreshes more often than every 5 seconds. A{" "}
              <code className="sc-mono">layout</code> places cards together; each bound child refreshes on its own.
            </p>
            {/* Full width: a two-column layout folds to one column below 600px, which the split view is. */}
            <div className="dev__preview" id="bound-layout">
              <CardRenderer card={{ id: "bound_layout", spec: BOUND_LAYOUT }} />
            </div>
            <details className="dev__spec" style={{ margin: "8px 0 20px" }}>
              <summary className="dev__spec-label">the layout&apos;s spec</summary>
              <pre className="sc-pre dev__code" tabIndex={0}>{JSON.stringify(BOUND_LAYOUT, null, 2)}</pre>
            </details>
            <SpecSplit spec={BOUND_CHART} label="refresh: { everyMs: 15000 }, while on screen">
              <CardRenderer card={{ id: "bound_chart", spec: BOUND_CHART }} />
            </SpecSplit>
            <SpecSplit spec={REFUSED_SOURCE} label="source names a write tool: never refreshed">
              <CardRenderer card={{ id: "refused_source", spec: REFUSED_SOURCE }} />
            </SpecSplit>
          </section>

          <section className="dev__section">
            <h2 className="dev__section-title">Every kind</h2>
            <p className="dev__section-note">
              <code className="sc-mono">CardCatalog</code> from <code className="sc-mono">@supersolutions/super-chat-ui</code>:
              every kind the registry knows, built-in and this host&apos;s own, drawn live from a sample beside its spec.
              Replay streams the spec in the way a <code className="sc-mono">visualize</code> call arrives. Interactive
              kinds pause the run; they never draw from a partial spec, so their replay stays a placeholder until the spec
              is whole.
            </p>
            {log.length ? (
              <div className="sc-card">
                <div className="sc-card__title">Actions received</div>
                <ul className="sc-list">
                  {log.map((line, i) => (
                    <li key={i} className="sc-mono">
                      {line}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <CardCatalog samples={SAMPLES} respond={respond} title={null} />
          </section>

          <section id="custom" className="dev__section">
            <h2 className="dev__section-title">Custom</h2>
            <p className="dev__section-note">
              A host&apos;s own card is a kind and a view in one file: <code className="sc-mono">defineCardKind</code> says
              what the model may send, <code className="sc-mono">defineCardView</code> draws it from the same{" "}
              <code className="sc-mono">Card.Root</code>, <code className="sc-mono">Card.Header</code> and{" "}
              <code className="sc-mono">Card.Actions</code> the built-ins use, so it sits in the thread like one of them.
              The <code className="sc-mono">vendorQuote</code> entry in the catalog above is one; here is what its
              validator says to a wrong spec, and how it draws itself once its details expire from saved history.
            </p>
          </section>

          <section className="dev__section dev__kind">
            <SpecSplit spec={BAD_QUOTE} label="rejected by the kind's validator">
              <div className="sc-card sc-card--error" role="note">
                <p className="sc-card__alt" style={{ color: "inherit" }}>
                  {(() => {
                    const result = vendorQuoteView.definition.validate(BAD_QUOTE);
                    return result.ok ? "Accepted." : result.error;
                  })()}
                </p>
              </div>
            </SpecSplit>
            <SpecSplit spec={{ kind: "vendorQuote", expired: true }} label="answered, then expired from saved history">
              <CardRenderer
                card={{
                  id: "s_vendorQuote_expired",
                  spec: { kind: "vendorQuote" } as CardSpec,
                  expired: true,
                  action: { cardId: "s_vendorQuote_expired", kind: "vendorQuote", type: "confirm", at: 0 },
                }}
              />
            </SpecSplit>
          </section>

          <section className="dev__section">
            <h2 className="dev__section-title">Failure modes are visible, not silent</h2>
            <p className="dev__section-note">
              A card this host can’t draw shows a plain line and its own alt text or title, and the kind and payload go to
              the console. A card whose data was trimmed out of saved history says so. Both beat a card that quietly
              disappears, and neither shows the person a kind name, an error or JSON.
            </p>
            <CardRenderer card={{ id: "unknown", spec: { kind: "sankey", nodes: [] } as CardSpec }} />
            <CardRenderer card={{ id: "expired", spec: { kind: "table" } as CardSpec, expired: true }} />
          </section>
        </div>
      </CardRendererProvider>
    </CardSourceProvider>
  );
}
