# Custom cards

A card is how the agent answers with something other than prose. superchat ships 24 kinds; this page is about
adding your own: a kind the model can choose, validated where it is accepted, drawn so it sits in the thread like
a built-in one.

A custom card is two things kept in one file:

- **the kind** (`defineCardKind`, from `@supersolutions/super-harness-core`): its name, the one-line summary the model
  reads when choosing, the JSON Schema it may send, and the checks that turn a bad spec into an error the model can
  fix;
- **the view** (`defineCardView`, from `@supersolutions/super-chat-ui`): the React component that draws it, built
  from the same `Card.*` primitives as the built-ins.

Live: the **Custom** section of the playground's `/cards` page
([`apps/playground/src/agent/custom-card.tsx`](../../apps/playground/src/agent/custom-card.tsx)) is the example
below, running.

## 1. The kind

```ts
import { defineCardKind } from "@supersolutions/super-harness-core";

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
  [`cards/registry.ts`](https://github.com/Super-Solution/super-harness/blob/main/packages/core/src/cards/registry.ts).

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
import { BUILTIN_CARDS, CardRegistry } from "@supersolutions/super-harness-core";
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

## 5. Compose: the `layout` kind

`layout` is a built-in kind that places other cards together: a stack, or a grid of 2 or 3 columns.

```ts
{ kind: "layout", title: "Launch week", arrange: "grid", columns: 2, children: [statsSpec, gaugeSpec, checklistSpec] }
```

- Every child goes through `registry.validate`, one level deeper, so a custom kind is checked inside a layout exactly
  as it is on its own, and an error names the child: `layout.children[1]: vendorQuote.price must be a number (got
  string).`
- No interactive children. A card that asks the user something stays at the top level of the conversation and is
  never folded inside another (the registry rejects it with a sentence the model can act on). This is why a layout
  holding your interactive kind is refused.
- At most 6 children, and layouts nest at most 2 deep (`LAYOUT_LIMITS`).
- While it streams, the children that have fully arrived are drawn whole and the last one as its own kind's
  preview, so the first finished card shows first.
- `estimateTokens` is the children's estimates added up (`registry.estimateTokens(spec)`).
- The view (`LayoutCardView`) draws no frame of its own and renders each child through `CardRenderer`, so your
  view draws your child. A grid becomes one column when the layout is 600px wide or less (a container query: it
  measures the layout, not the window), and each child compacts on its own column's width.

A layout has no state and no buttons. An interface the agent builds and updates, with controls on it, is a surface
([surfaces.md](surfaces.md)); keep the two apart.

A kind of your own that holds other cards can do the same: `validate`, `partial` and `estimateTokens` receive a
second argument, `{ registry, depth }`, when the registry calls them. Check each child with
`ctx.registry.validate(child, ctx.depth + 1)`.

## 6. Refresh: `source` and `bindable`

A card can carry where its data came from, so the person can refresh it without asking the model again.

```ts
{
  kind: "stats",
  title: "Support, right now",
  items: [/* … */],
  source: { tool: "getSupportStats", input: { team: "billing" }, refresh: { everyMs: 60_000 } },
}
```

`refresh` is `"manual"` (the default: a Refresh button) or `{ everyMs }` (also on a timer while the card is on screen
and the page is visible; at least 5000). The built-in `table`, `stats` and `chart` accept a `source`; any other kind
with one is rejected, so the model hears about it.

**Your kind opts in with `bindable`:** `true` lets a refresh replace any field but `kind` and `source`; a list names
the only fields it may replace (`table` is `["columns", "rows", "caption"]`). Add `source: cardSourceSchema` to the
kind's schema so the model is told it may send one.

```ts
import { cardSourceSchema, defineCardKind } from "@supersolutions/super-harness-core";

export const queueKind = defineCardKind({
  kind: "queue",
  summary: "…",
  bindable: ["items"],
  schema: { type: "object", required: ["items"], properties: { items: { type: "array" }, source: cardSourceSchema } },
});
```

**What a refresh may call.** Only a tool that says `side: "read"` (a tool that leaves `side` out does not count),
granted by the run's presets with deny applied last. A skill's `allow` does not count: it grants relevance for a turn,
not authority that outlives it on a card. The input is checked against the tool's schema at each refresh, and one
card refreshes at most once a second whatever it asks. Core's `authorizeCardSource` and `createCardSourceRunner` are
that gate.

**What the tool returns.** Either the fields themselves (`{ items: [...] }`) or a card of the same kind
(`withCard(data, spec)` or `{ output, card }`), whose bindable fields are taken. The result must pass the kind's
`validate`; when it does not, the card keeps its data and says the refresh failed.

**Turning it on.** Nothing refreshes until the host says so:

```tsx
import { CardSourceProvider } from "@supersolutions/super-chat-ui";

<AgentProvider client={client}>
  <CardSourceProvider>                 {/* the client's tools and presets run the source */}
    <CardRendererProvider renderers={BUILTIN_RENDERERS}>
      <Thread />
    </CardRendererProvider>
  </CardSourceProvider>
</AgentProvider>
```

A bound card then gets a line at its foot, drawn by `Card.Root` inside its own frame: "As of the reply", "Updated
14:03, after the reply", "Couldn't refresh…", or "Can't refresh here" for a source that may not run, and a Refresh
button. The refreshed data is kept by the provider, by card id. It is not written to the conversation and the model is
not told. A view not drawn with `Card.Root` can call `useCardSourceBinding(card, registry)` and draw
`<CardSourceBar binding={…} />` itself.

`<CardSourceProvider run={myRunner} check={myCheck}>` runs sources your own way (a server route, for instance);
`run={null}` turns refreshing off below it. A runner of your own must keep the rule: tools that read, nothing else.
Without `check`, such a card refreshes only when the person asks, never on a timer.

**`AgentClient.invokeTool` with `origin: "card"`.** The provider's own runner is
`client.invokeTool(source.tool, source.input, { origin: "card", cardId, signal })`. For that origin `invokeTool`
applies `authorizeCardSource` (read tools the presets grant, deny last, input checked) and the per-card rate limit,
runs the tool directly, and returns `{ state, output?, failure?, message? }` with the output as the tool gave it, a
same-kind card included. Nothing is written to the conversation, no turn is committed, the model is not told, and it
may run while a turn is in progress. A host with its own `CardSourceProvider` can wire the same call:

```tsx
<CardSourceProvider
  run={(source, { cardId, signal }) => client.invokeTool(source.tool, source.input ?? {}, { origin: "card", cardId, signal })}
  check={myCheck}
>
```

The default origin, `"ui"`, is for the app's own buttons (`useAction`): it records the press in the conversation and
accepts write and confirm tools behind the approval card, which a card refresh must never do. The playground's
`/cards` page runs its refresh demo through `origin: "card"` (`apps/playground/src/agent/card-sources.ts`).

## 7. A catalog page: `CardCatalog`

`CardCatalog` lists every kind the registry in force knows, your own included, each drawn live from a sample beside
its spec, with a replay of the spec streaming in the way a `visualize` call arrives. Interactive kinds replay as a
placeholder until whole, as they are drawn in a conversation.

```tsx
import { CardCatalog, catalogLabelsZhTW } from "@supersolutions/super-chat-ui";

<CardRendererProvider renderers={BUILTIN_RENDERERS} cards={CUSTOM_CARDS}>
  <CardCatalog samples={{ vendorQuote: VENDOR_QUOTE_SAMPLE, table: TABLE_SAMPLE }} respond={log} />
</CardRendererProvider>
```

`samples` takes one spec or a list per kind; a kind without one is listed with its summary. `kinds` picks and
orders the kinds, `showSpec` and `replay` turn those parts off, and `labels={catalogLabelsZhTW}` switches its
words to Traditional Chinese. The playground's `/cards` page is this component.

