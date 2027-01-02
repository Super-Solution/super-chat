---
name: define-card
description: Add a custom agent card kind to a superchat app (the @supersolutions/super-chat-* packages) with defineCardKind and defineCardView, draw it with the Card.* primitives, register it with the client and the UI, give it its own expired state, and test it without a model call. Use when asked to add, create or define a card, card kind, card view or card renderer for a superchat agent, or to make the agent answer with a new kind of card.
---

# Define a custom card

A superchat card is a structured tool output the UI draws instead of prose. A custom card is two halves kept in one
file: the **kind** (what the model may send, validated where it is accepted) and the **view** (how it is drawn).
Both are registered, or the card either fails validation or falls back to a plain line.

Reference: `docs/guide/custom-cards.md`. Worked example: `apps/playground/src/agent/custom-card.tsx` (shown on the
playground's `/cards` page, Custom section). Tests to copy from:
`packages/bindings/react-ui/src/cards/define-card-view.test.tsx`.

## Before you write code

1. Check the 24 built-in kinds first (`cards/builtin.ts` in Super Harness, or `/cards` in the playground):
   `table`, `stats`, `chart`, `timeline`, `keyvalue`, `progress`, `media`, `markdown`, `document`, `editreview`,
   `email`, `code`, `diff`, `comparison`, `checklist`, `callout`, `citations`, `funnel`, `gauge`, `tree`, `layout`,
   `choice`, `form`, `confirm`. If one fits, use it. A custom kind is for a shape none of them has. Several cards
   shown together is a `layout` of built-ins, not a new kind.
   If the card's data should refresh from a read tool without the model, give the kind `bindable` and
   `source: cardSourceSchema` in its schema (guide, section 6).
2. Decide whether the card **asks the user something** (accept, pick, fill). If yes it is `interactive: true`: the
   run waits for the answer, and the answer becomes the tool result the model reads next.
3. Find where the host builds its `CardRegistry` (core) and mounts `CardRendererProvider` (ui). Both registrations go
   there.

## 1. The kind (core, no React)

```ts
import { defineCardKind } from "@supersolutions/super-harness-core";

export type Thing = { kind: "thing"; name: string; amount: number; notes?: string[] };

export const thing = defineCardKind({
  kind: "thing",                                  // unique; never a built-in name
  summary: "One … with … for the user to …",      // ONE line: this is what the model reads when choosing
  schema: {
    type: "object",
    required: ["name", "amount"],
    properties: { name: { type: "string" }, amount: { type: "number" }, notes: { type: "array", items: { type: "string" } } },
  },
  interactive: false,                             // true only if the card asks the user something
  estimateTokens: (spec) => 30 + 10 * ((spec as Thing).notes?.length ?? 0),   // optional
  validate: (spec) =>                             // optional: rules beyond the schema's types
    (spec as Thing).amount < 0 ? { ok: false, error: "thing.amount must be zero or more.", expected: "amount: 10" } : { ok: true },
});
```

Rules:

- Always `defineCardKind`, never a bare object: it makes `validate` also enforce the schema's **types**, so a wrong
  field goes back to the model as `thing.amount must be a number (got string).` Required fields, enums and ranges
  are your own `validate`'s job; its error wins. Write errors the model can act on: field path, what is wrong, an
  `expected` example.
- The summary may use the host's domain words (a custom kind belongs to a domain). Do **not** add the kind to
  `BUILTIN_CARDS` or change a built-in summary: built-in summaries must stay domain-neutral.
- `partial(spec)` is optional, for read-only kinds that should draw while streaming; its result must pass `validate`.
  It is ignored on interactive kinds.

## 2. The view (ui)

```tsx
import { Card, defineCardView, type CardExpiredProps, type CardRendererProps } from "@supersolutions/super-chat-ui";

function ThingView({ spec, card, respond, answered, partial }: CardRendererProps<Thing>) {
  return (
    <Card.Root>
      <Card.Header overline="Thing" title={spec.name} aside={<span className="sc-pill">{spec.amount}</span>} />
      {spec.notes?.length ? <Card.Body as="ul" className="sc-list">{spec.notes.map((n, i) => <li key={i}>{n}</li>)}</Card.Body> : null}
      <Card.Caption>…</Card.Caption>
    </Card.Root>
  );
}

function ThingExpired({ card }: CardExpiredProps) {
  // card.spec is only { kind } now; card.action (the user's answer) survives.
  return <Card.Root className="sc-card--muted"><Card.Body as="p" className="sc-card__alt">This thing expired from saved history.</Card.Body></Card.Root>;
}

export const thingView = defineCardView(thing, ThingView, { expired: ThingExpired });
```

Build the view only from the primitives and the kit's existing classes and tokens:

| part | use for |
| --- | --- |
| `Card.Root` | the frame. `interactive` + `waiting={!done}` for a card that asks; `as="form"` for fields submitted together; `danger` for something irreversible |
| `Card.Header` | `title`, optional `overline`, optional `aside` (pill or count; `aside={null}` keeps the row) |
| `Card.Prompt` | the question an interactive card asks |
| `Card.Body` | the content; `as="dl" \| "ol" \| "ul" \| "p" \| …` with a layout class (`sc-kv`, `sc-list`, …) |
| `Card.Caption` | muted line under the body |
| `Card.Actions` | buttons (`sc-btn`, `sc-btn--primary`, `sc-btn--ghost`); `aux` only for Copy/Download utilities |
| `Card.Footnote` | what became of an answered card, optional `tone` |
| `Card.Provenance` | optional: `tool`, `callId`, `ms`, `tokens` or `spec` |

Rules:

- No colours, fonts or spacing of your own: use `sc-*` classes and `--sc-*` tokens, so themes and dark mode apply.
- Text from the spec is model output: render it as text. Links go through `safeHref` from
  `@supersolutions/super-chat-ui-core`, with `rel="noopener noreferrer nofollow"`.
- **Interactive views:** read the answer from `card.action` (the durable record, it survives a reload), not only
  from local state. Answer with
  `respond?.({ cardId: card.id, callId: card.callId, kind: "thing", type: "confirm" | "cancel" | "submit" | "select", value })`.
  Once answered, keep the card visible with controls disabled or replaced by a `Card.Footnote`. Never put `aux`
  actions next to a decision.
- **Read-only views:** when `partial` is true, hide anything that acts on incomplete data (copy, sort, totals).
- Leave out `{ expired }` and the kit draws its generic expired line and never calls your view for an expired card.
  Pass it when the card should say something specific, such as what the user decided.

## 3. Register both halves

```tsx
import { BUILTIN_CARDS, CardRegistry } from "@supersolutions/super-harness-core";
import { BUILTIN_RENDERERS, CardRendererProvider } from "@supersolutions/super-chat-ui";

const cards = new CardRegistry([...BUILTIN_CARDS, thingView.definition]);   // AgentClient({ …, cards })
const CUSTOM_CARDS = [thingView];                                           // module scope, not inline per render

<CardRendererProvider renderers={BUILTIN_RENDERERS} cards={CUSTOM_CARDS}>…</CardRendererProvider>
```

A tool then attaches the card to its result (`withCard(output, spec)`, `ctx.emitCard(spec)` or a `card` field), or
the model picks it through `visualize`. A tool that must wait for an interactive card's answer uses
`ctx.requestCard`. In development the provider warns once about a registered kind with no renderer: if you see that
warning for your kind, the view is not in `cards`.

## 4. Test it (no model calls)

Use vitest and `renderToStaticMarkup`, as in `define-card-view.test.tsx`:

1. `thing.validate(goodSpec)` is `{ ok: true }`; a spec with a wrong type and one that breaks your own rule each
   return the exact error string.
2. `<CardRendererProvider cards={[thingView]}><CardRenderer card={{ id, spec }} /></CardRendererProvider>` contains
   the title and body.
3. Interactive: the rendered card has `data-waiting`; with `card.action` set it shows the footnote, not the buttons.
   A `partial` render of an interactive kind is empty.
4. Expired: `card={{ id, spec: { kind: "thing" }, expired: true, action }}` renders your expired view (or the generic
   line if you gave none), and never your main view.

## Done when

- The kind and the view live in one module and export `thingView` (and the spec type).
- Both are registered where the host builds its registry and provider.
- Tests above pass; in a repo with the superchat gate, `pnpm verify` passes.
- A `CHANGELOG.md` entry under `## Unreleased` if the repo keeps one.
