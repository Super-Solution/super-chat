import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BUILTIN_CARDS, CardRegistry, defineCardKind, type Card as CardData, type CardSourceRunner, type CardSpec } from "@supersolutions/super-harness-core";
import { Card } from "./Card.js";
import { CardCatalog, catalogLabelsZhTW } from "./CardCatalog.js";
import { defineCardView } from "./define-card-view.js";
import { BUILTIN_RENDERERS } from "./index.js";
import { CardSourceProvider } from "../card-source-provider.js";
import { CardRenderer, CardRendererProvider, type CardRendererProps } from "../renderer-registry.js";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const stats = { kind: "stats", items: [{ label: "Open", value: 12 }] } as CardSpec;
const table = { kind: "table", title: "Queue", columns: [{ key: "a", label: "Ticket" }], rows: [{ a: "T-1" }, { a: "T-2" }] } as CardSpec;

const draw = (node: ReactElement) => renderToStaticMarkup(<CardRendererProvider renderers={BUILTIN_RENDERERS}>{node}</CardRendererProvider>);

describe("layout card view", () => {
  it("draws each child with its own kind's view, in the arrangement asked for", () => {
    const card: CardData = { id: "l1", spec: { kind: "layout", title: "Support today", arrange: "grid", columns: 3, children: [stats, table] } as CardSpec };
    const html = draw(<CardRenderer card={card} />);
    expect(html).toContain('<section class="sc-layout sc-layout--grid" aria-label="Support today">');
    expect(html).toContain('style="--sc-layout-cols:3"');
    expect(text(html)).toContain("Open 12");
    expect(text(html)).toContain("Queue");
    expect(text(html)).toContain("T-2");
  });

  it("is one column as a stack", () => {
    const html = draw(<CardRenderer card={{ id: "l1", spec: { kind: "layout", arrange: "stack", children: [stats] } as CardSpec }} />);
    expect(html).toContain("sc-layout--stack");
    expect(html).toContain('style="--sc-layout-cols:1"');
  });

  it("draws a custom kind's child with its view", () => {
    const note = defineCardKind({ kind: "note", summary: "A note.", schema: { type: "object", properties: { body: { type: "string" } } } });
    const NoteView = ({ spec }: CardRendererProps<{ kind: "note"; body: string }>) => (
      <Card.Root>
        <Card.Body>{`Note: ${spec.body}`}</Card.Body>
      </Card.Root>
    );
    const html = renderToStaticMarkup(
      <CardRendererProvider renderers={BUILTIN_RENDERERS} cards={[defineCardView(note, NoteView)]}>
        <CardRenderer card={{ id: "l1", spec: { kind: "layout", arrange: "stack", children: [{ kind: "note", body: "hi" }] } as CardSpec }} />
      </CardRendererProvider>,
    );
    expect(text(html)).toContain("Note: hi");
  });

  it("refreshes each bound child on its own", () => {
    const run = vi.fn<CardSourceRunner>();
    const html = renderToStaticMarkup(
      <CardSourceProvider run={run}>
        <CardRendererProvider renderers={BUILTIN_RENDERERS}>
          <CardRenderer card={{ id: "l1", spec: { kind: "layout", arrange: "grid", children: [{ ...stats, source: { tool: "readStats" } }, table] } as CardSpec }} />
        </CardRendererProvider>
      </CardSourceProvider>,
    );
    // One refresh line, inside the bound child's frame; the layout and the table have none.
    expect(html.match(/sc-card__source"/g)).toHaveLength(1);
    expect(html).toMatch(/<div class="sc-layout__cell"><div class="sc-bound"><div class="sc-card"><div class="sc-card__body sc-stats">/);
  });

  it("marks only the last child as still arriving while the layout streams", () => {
    const seen: (boolean | undefined)[] = [];
    const Spy = (props: CardRendererProps) => {
      seen.push(props.partial);
      return null;
    };
    renderToStaticMarkup(
      <CardRendererProvider renderers={{ ...BUILTIN_RENDERERS, stats: Spy as never }}>
        <CardRenderer card={{ id: "l1", spec: { kind: "layout", arrange: "stack", children: [stats, stats] } as CardSpec }} partial />
      </CardRendererProvider>,
    );
    expect(seen).toEqual([undefined, true]);
  });
});

describe("CardCatalog", () => {
  const quote = defineCardView(
    defineCardKind({ kind: "quote", summary: "One offer with its price.", schema: { type: "object" }, interactive: true }),
    () => <Card.Root interactive>Quote view</Card.Root>,
  );

  it("lists every kind in the registry, built-in and custom, with samples drawn live beside their spec", () => {
    const html = renderToStaticMarkup(
      <CardRendererProvider renderers={BUILTIN_RENDERERS} cards={[quote]}>
        <CardCatalog samples={{ stats, quote: { kind: "quote" } as CardSpec }} />
      </CardRendererProvider>,
    );
    for (const def of new CardRegistry(BUILTIN_CARDS).list()) expect(html).toContain(`id="card-${def.kind}"`);
    expect(html).toContain('id="card-quote"');
    expect(html).toContain("Quote view");
    expect(text(html)).toContain("Open 12");
    expect(html).toContain("&quot;kind&quot;: &quot;stats&quot;");
    expect(text(html)).toMatch(/quote Interactive Custom One offer with its price\./);
    expect(text(html)).toMatch(/stats Refreshable/);
    expect(text(html)).toContain("No sample for this kind yet.");
    // Read-only kinds first, then the ones that ask.
    expect(html.indexOf("Show information")).toBeLessThan(html.indexOf("Ask the person"));
    expect(html.indexOf('id="card-stats"')).toBeLessThan(html.indexOf('id="card-confirm"'));
  });

  it("shows only the kinds asked for, in that order, and speaks zh-TW when told", () => {
    const html = renderToStaticMarkup(
      <CardRendererProvider renderers={BUILTIN_RENDERERS}>
        <CardCatalog kinds={["table", "stats", "nope"]} samples={{ stats, table }} labels={catalogLabelsZhTW} showSpec={false} replay={false} />
      </CardRendererProvider>,
    );
    expect(html.indexOf('id="card-table"')).toBeLessThan(html.indexOf('id="card-stats"'));
    expect(html).not.toContain('id="card-chart"');
    expect(html).not.toContain("card-nope");
    expect(text(html)).toContain("卡片種類");
    expect(text(html)).toContain("可更新");
    expect(html).not.toContain("sc-catalog__spec");
    expect(html).not.toContain("重播串流");
  });
});
