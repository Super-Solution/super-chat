# Custom cards

A card is how the agent answers with something other than prose. superchat ships 23 kinds; this page is about
adding your own: a kind the model can choose, validated where it is accepted, drawn so it sits in the thread like
a built-in one.

A custom card is two things kept in one file:

- **the kind** (`defineCardKind`, from `@supersolutions/super-chat-core`): its name, the one-line summary the model
  reads when choosing, the JSON Schema it may send, and the checks that turn a bad spec into an error the model can
  fix;
- **the view** (`defineCardView`, from `@supersolutions/super-chat-ui`): the React component that draws it, built
  from the same `Card.*` primitives as the built-ins.

Live: the **Custom** section of the playground's `/cards` page
([`apps/playground/src/agent/custom-card.tsx`](../../apps/playground/src/agent/custom-card.tsx)) is the example
below, running.

## 1. The kind

```ts
import { defineCardKind } from "@supersolutions/super-chat-core";

export type VendorQuote = { kind: "vendorQuote"; vendor: string; price: number; currency?: string; terms?: string[] };

export const vendorQuote = defineCardKind({
  kind: "vendorQuote",
  summary: "One vendor's offer with its price and terms, for the user to accept or decline.",
  schema: {
    type: "object",
    required: ["vendor", "price"],
    properties: {
      vendor: { type: "string" },
      price: { type: "number" },
      currency: { type: "string" },
      terms: { type: "array", items: { type: "string" } },
    },
  },
  interactive: true,                        // it asks the user something: the run waits for the answer
  estimateTokens: (spec) => 40 + 12 * ((spec as VendorQuote).terms?.length ?? 0),
  validate: (spec) =>
    (spec as VendorQuote).price < 0 ? { ok: false, error: "vendorQuote.price must be zero or more." } : { ok: true },
});
```

- `defineCardKind` makes `validate` also enforce the types the schema declares: `price: "18k"` goes back to the
  model as `vendorQuote.price must be a number (got string).` Your own `validate` runs first and its error wins;
  leave it out when the types are the whole check. Required fields, enums and ranges are your `validate`'s job.
- The **summary** is what steers the model's choice. A built-in kind's summary must stay free of domain nouns; yours
  belongs to your domain and may name it.
- `interactive: true` makes the card part of the run's control flow: it is never drawn while its spec is still
  streaming, never collapsed, and the user's answer becomes the tool result. Leave it out for a read-only card.
- `partial(spec)` (optional, read-only kinds only) draws a card while it streams in; see `CardKindDefinition` in
  [`cards/registry.ts`](../../packages/core/src/cards/registry.ts).

## 2. The view

```tsx
import { Card, defineCardView, type CardExpiredProps, type CardRendererProps } from "@supersolutions/super-chat-ui";

function VendorQuoteView({ spec, card, respond, answered }: CardRendererProps<VendorQuote>) {
  const decided = card.action?.type;              // the durable record of the answer, kept in saved history
  const done = answered || decided != null;
  const answer = (type: "confirm" | "cancel") =>
    respond?.({ cardId: card.id, callId: card.callId, kind: "vendorQuote", type });

  return (
    <Card.Root interactive waiting={!done}>
      <Card.Header overline="Quote" title={spec.vendor} aside={<span className="sc-pill">{spec.price}</span>} />
      {spec.terms?.length ? (
        <Card.Body as="ul" className="sc-list">{spec.terms.map((t, i) => <li key={i}>{t}</li>)}</Card.Body>
      ) : null}
      {done ? (
        <Card.Footnote tone={decided === "confirm" ? "positive" : "warning"}>{decided === "confirm" ? "Accepted." : "Declined."}</Card.Footnote>
      ) : (
        <Card.Actions>
          <button type="button" className="sc-btn sc-btn--primary" onClick={() => answer("confirm")}>Accept quote</button>
          <button type="button" className="sc-btn sc-btn--ghost" onClick={() => answer("cancel")}>Decline</button>
        </Card.Actions>
      )}
    </Card.Root>
  );
}

function VendorQuoteExpired({ card }: CardExpiredProps) {
  return (
    <Card.Root className="sc-card--muted">
      <Card.Header overline="Quote" />
      <Card.Body as="p" className="sc-card__alt">
        {card.action?.type === "confirm" ? "You accepted this quote; its details are no longer in saved history." : "This quote expired from saved history."}
      </Card.Body>
    </Card.Root>
  );
}

export const vendorQuoteView = defineCardView(vendorQuote, VendorQuoteView, { expired: VendorQuoteExpired });
```

### The primitives

| part | draws | notes |
| --- | --- | --- |
| `Card.Root` | the frame (`sc-card`) | `as="form"` for a form; `interactive` and `waiting` for a card that asks; `danger` for an action that cannot be undone; other props (`role`, `data-*`) pass through |
| `Card.Header` | title (`sc-card__title`) | `overline` above it; `aside` (a pill, a count) lays it out as a row, and `aside={null}` keeps the row while hiding it |
| `Card.Prompt` | the question an interactive card asks | |
| `Card.Body` | the card's own content | `as="dl" \| "ol" \| "ul" \| …`; adds the `sc-card__body` hook class and no box, so your layout class lays it out |
| `Card.Caption` | a muted line under the body | |
| `Card.Actions` | a row of buttons | `aux` for Copy/Download-style utilities that wait for hover on a mouse; never on a decision |
| `Card.Footnote` | what became of an answered card | muted, or a `tone` |
| `Card.Provenance` | tool · time · token estimate | opt-in on any card: `tool`, `callId`, `ms`, `tokens`, or `spec` to estimate through the kind's `estimateTokens` |

Every built-in renderer is drawn with these parts, so the class names and spacing are the ones themes already
style. Use the kit's existing classes (`sc-pill`, `sc-btn`, `sc-kv`, `sc-list`, `sc-tone--*`) and tokens for the
rest rather than colours of your own.

### Expired cards

Card payloads are trimmed out of saved history. A reloaded card then has `card.expired === true` and its spec is
only `{ kind }`; `card.action`, the user's answer, survives. Without the `expired` option the kit draws its generic
line ("This result expired from saved history. Ask again to refresh it.") and your view is never called. With it,
your component draws the card instead, and can say what was decided.

## 3. Register both halves

```tsx
import { BUILTIN_CARDS, CardRegistry } from "@supersolutions/super-chat-core";
import { BUILTIN_RENDERERS, CardRendererProvider } from "@supersolutions/super-chat-ui";

const cards = new CardRegistry([...BUILTIN_CARDS, vendorQuoteView.definition]);   // the client validates with it
const CUSTOM_CARDS = [vendorQuoteView];                                             // module scope, or memoised

<AgentProvider client={new AgentClient({ /* … */ cards })}>
  <CardRendererProvider renderers={BUILTIN_RENDERERS} cards={CUSTOM_CARDS}>
    <Thread />
  </CardRendererProvider>
</AgentProvider>
```

`cards` adds each view's renderer and expired view, and its definition to the registry the UI checks, so an
interactive custom kind is treated as one even where the host's registry is not in reach. In development the
provider warns once about any registered kind with no renderer.

A tool attaches the card to its result (`withCard`, `ctx.emitCard` or a `card` field), or the model picks it
through `visualize`, which lists the registry's kinds and their summaries. See
[getting started](getting-started.md#2-wire-the-subsystems) for the registries.

## 4. Test it

No model call is needed:

```ts
// the kind
expect(vendorQuote.validate({ kind: "vendorQuote", vendor: "A", price: "18k" }))
  .toMatchObject({ ok: false, error: "vendorQuote.price must be a number (got string)." });

// the view, expired included
const html = renderToStaticMarkup(
  <CardRendererProvider cards={[vendorQuoteView]}>
    <CardRenderer card={{ id: "q", spec: { kind: "vendorQuote" }, expired: true, action: { cardId: "q", kind: "vendorQuote", type: "confirm", at: 0 } }} />
  </CardRendererProvider>,
);
expect(html).toContain("You accepted this quote");
```

[`define-card-view.test.tsx`](../../packages/bindings/react-ui/src/cards/define-card-view.test.tsx) has more.
