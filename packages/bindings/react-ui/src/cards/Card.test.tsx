import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CardRegistry, defineCardKind } from "@supersolutions/super-harness-core";
import { Card } from "./Card.js";
import { CardRendererProvider } from "../renderer-registry.js";
import { LabelsProvider, zhTW } from "../labels.js";

const html = (node: React.ReactNode) => renderToStaticMarkup(<>{node}</>);

describe("Card primitives draw the markup the built-in cards always had", () => {
  it("a read-only card: frame, title, body, caption", () => {
    expect(
      html(
        <Card.Root>
          <Card.Header title="Revenue" />
          <Card.Body as="dl" className="sc-kv">x</Card.Body>
          <Card.Caption>In USD</Card.Caption>
        </Card.Root>,
      ),
    ).toBe(
      '<div class="sc-card"><div class="sc-card__title">Revenue</div><dl class="sc-card__body sc-kv">x</dl><div class="sc-muted sc-card__caption">In USD</div></div>',
    );
  });

  it("draws no title for an empty one", () => {
    expect(html(<Card.Header title="" />)).toBe("");
    expect(html(<Card.Header />)).toBe("");
  });

  it("an interactive card: the waiting marker only while it waits, danger after the caller's classes", () => {
    expect(html(<Card.Root interactive waiting danger className="sc-confirm" />)).toBe(
      '<div class="sc-card sc-card--interactive sc-confirm sc-card--danger" data-waiting=""></div>',
    );
    expect(html(<Card.Root interactive waiting={false} />)).toBe('<div class="sc-card sc-card--interactive"></div>');
    // A read-only card never carries the marker, whatever it is passed.
    expect(html(<Card.Root waiting />)).toBe('<div class="sc-card"></div>');
  });

  it("can be a form", () => {
    expect(html(<Card.Root as="form" interactive waiting />)).toBe('<form class="sc-card sc-card--interactive" data-waiting=""></form>');
  });

  it("a header with an aside is a row, and keeps it while the aside is hidden", () => {
    expect(html(<Card.Header title="Steps" titleAs="span" aside={<span className="sc-pill">2/3</span>} />)).toBe(
      '<div class="sc-card__head"><span class="sc-card__title">Steps</span><span class="sc-pill">2/3</span></div>',
    );
    expect(html(<Card.Header aside={null} />)).toBe('<div class="sc-card__head"><span></span></div>');
  });

  it("an overline sits above the title", () => {
    expect(html(<Card.Header overline="Quote" title="Acme" />)).toBe(
      '<div class="sc-card__overline">Quote</div><div class="sc-card__title">Acme</div>',
    );
  });

  it("actions, aux actions, prompt and footnotes", () => {
    expect(html(<Card.Actions>b</Card.Actions>)).toBe('<div class="sc-card__actions">b</div>');
    expect(html(<Card.Actions aux>b</Card.Actions>)).toBe('<div class="sc-card__actions sc-card__actions--aux">b</div>');
    expect(html(<Card.Prompt>Pick one</Card.Prompt>)).toBe('<p class="sc-card__prompt">Pick one</p>');
    expect(html(<Card.Footnote>Skipped.</Card.Footnote>)).toBe('<div class="sc-muted sc-card__footnote">Skipped.</div>');
    expect(html(<Card.Footnote tone="positive">Confirmed.</Card.Footnote>)).toBe('<div class="sc-card__footnote sc-tone--positive">Confirmed.</div>');
  });
});

describe("Card.Provenance", () => {
  const text = (s: string) => s.replace(/<[^>]+>/g, "").trim();

  it("names the tool, its time and the card's weight in context", () => {
    const out = html(<Card.Provenance tool="search_vendors" callId="call_7" ms={1250} tokens={340} />);
    expect(text(out)).toMatch(/^search_vendors · .+ · ~340 tokens$/);
    expect(out).toContain('title="call_7"');
    expect(out).toContain('aria-label="How this card was made"');
  });

  it("estimates tokens from the spec through the kind's estimateTokens", () => {
    const quote = defineCardKind({ kind: "quote", summary: "An offer.", schema: { type: "object" }, estimateTokens: () => 42 });
    const out = html(
      <CardRendererProvider registry={new CardRegistry([quote])}>
        <Card.Provenance spec={{ kind: "quote" }} />
      </CardRendererProvider>,
    );
    expect(text(out)).toBe("~42 tokens");
  });

  it("speaks the host's language", () => {
    expect(text(html(<LabelsProvider labels={zhTW}><Card.Provenance tokens={12} /></LabelsProvider>))).toBe("約 12 tokens");
  });

  it("draws nothing when it knows nothing", () => {
    expect(html(<Card.Provenance />)).toBe("");
  });
});
