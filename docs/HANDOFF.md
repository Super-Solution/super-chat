# Handoff

## Release checkpoint (updated 2026-12-16)

All nine public packages, `@supersolutions/super-chat-{core,client,server,ui-core,router,react,ui,plugin,react-native}`,
are on npm at **0.9.0** (Apache-2.0, SUPER SOLUTION LABS INC as copyright holder). Earlier versions under
`@super-solution/*` or the former `@zzyzxlabs/*` scope are superseded. Releases are cut with the manual
**Publish npm packages** workflow; see [`NPM-PUBLISHING.md`](NPM-PUBLISHING.md). What has landed since 0.9.0
is under `## Unreleased` in [`CHANGELOG.md`](../CHANGELOG.md) and reaches consumers only with the next release.
What is planned next, and what is being built now, is in [`ROADMAP.md`](ROADMAP.md).

The notes from "Written 2026-08-04" on predate the version reset of 2026-11-07. They describe the code
accurately unless a later note says otherwise; version numbers and downstream-consumer remarks in them refer
to the old line.

Written 2026-08-04, at the end of the session that built this. For whoever picks
it up next — probably a future me with no memory of any of it.

Read this before `README.md`. The README says what the framework *is*; this says
what you need to know to *change it safely*.

---

## Orientation, in 60 seconds

```
packages/core                    the whole engine. isomorphic, no React, no LLM SDK.
packages/client                  AgentClient and its store: threads, run control. no React.
packages/ui-core                 headless UI logic: markdown, formatting, export. no React, no DOM.
backends/typescript/server       createProxyHandler, the allowlisting proxy route.
packages/bindings/react          hooks over an AgentClient store. thin.
packages/bindings/react-ui       card renderers, chat and composer primitives, context inspector.
packages/bindings/react-native   native thread, composer and card host.
packages/integrations/router     Super Router / InferenceGateway provider.
packages/integrations/plugin     installs a ChatPlugin's tools and card kinds.
apps/playground                  Next.js experiences and dev panels. runs with NO API key.
apps/site                        the project site.
```

Nine public packages; [`PACKAGES.md`](PACKAGES.md) has the layers and `scripts/check-architecture.mjs` enforces them.

```bash
pnpm install && pnpm build && pnpm dev     # → http://localhost:3210
pnpm verify                                # architecture, build, size, typecheck, tests
pnpm test                                  # ~1,400 vitest tests in ~110 files, under a minute
pnpm test:rwd                              # ~280 Playwright checks: 7 spec files × 4 viewports
```

The playground has two halves. The gallery at `/` leads to three product-shaped
**experiences** (`/experiences/legal`, `/experiences/companion`,
`/experiences/defi`), each its own agent on the scripted transport, which show
the runtime doing a whole job. The **dev panels** (`/cards` `/agent-ui`
`/skills` `/tools` `/requests` `/app-state` `/documents` `/run` and others) are
one panel per capability, aimed at a developer evaluating the framework. An
earlier instruction kept the playground to panels only; the experiences were
added later, so the panels remain the place a single capability is shown.

**Naming**: the framework is **superchat**, matching the repo — CSS prefix
`sc-`, storage keys `superchat:*`. Keep both consistent when you add a surface:
a stray prefix is how a theme override silently stops applying.

**Publish scope**: the publishable packages (`core`, `react`, `ui`, and the others listed in `docs/PACKAGES.md`) are
scoped `@supersolutions/super-chat-*` and publish to the **public npm registry**
under the supersolutions org. `apps/playground` stays `@superchat/playground`: it's
`private: true` and never published. "superchat" the *project* is still called
superchat everywhere else (README, CSS prefix, storage keys) — only the
registry-facing package names carry the scope.

**Pack with `pnpm`, never `npm publish` a package folder.** The packages depend
on each other through `workspace:*`, and it is *pnpm* that rewrites that to a
real version at pack time. `npm publish` run in a package folder ships the
literal `workspace:*` and every install of that package fails. Releases go
through the manual **Publish npm packages** workflow, which builds once, runs
`pnpm pack` for each package and publishes those tarballs in dependency order
(see [`NPM-PUBLISHING.md`](NPM-PUBLISHING.md)). Do not publish from a working
copy.

---

## The load-bearing decisions

These were chosen deliberately, some of them against the obvious alternative.
Changing one is fine — reversing it *by accident* is not.

**Hand-rolled provider adapters, no Vercel AI SDK.** The explicit ask was to own
the request shape. `packages/core/src/providers/openai/map-in.ts` is the heart of
the project. Two builders, sharing no object literals, because Responses and Chat
Completions disagree about nearly every field and conflating them is the single
largest source of 400s. If you ever feel like factoring out "the common parts",
read the comparison table at the top of `wire.ts` first.

**Transport is a seam, not a config flag.** The adapter never holds a credential;
it describes a call and hands it to a `Transport`. That is why the same adapter
code runs server-proxied, BYOK-direct, and against a scripted demo. It is also
what makes `apps/playground/src/agent/demo-transport.ts` an honest demo rather
than a mock — it replaces the network and nothing else.

**Context is derived, never accumulated.** `ContextBuilder.build()` runs fresh
every turn and emits a `ContextTrace` recording why each layer was included,
truncated or dropped. Determinism matters here: same inputs must produce the same
request, or prompt caching never hits.

**Presets are allowlists.** A newly registered tool is invisible until someone
puts it in one. Do not "improve" this into a denylist.

**A document is a sixth persistence seam, deliberately not an app-state
binding.** The other five all mismatch: `FileStore` holds immutable provider
refs and a document changes; `ThreadStore` is trimmed by compaction and a
document outlives its thread; `MemoryStore` has no notion of position, so
nothing to address; `Retriever` is read-only; and `app-state`'s own header rules
out "diffing, CRDT, bidirectional sync". That last exclusion is right for UI
state and wrong for documents, because **for a document the diff IS the
product** — it is what the user approves. Don't merge the two into a "general
state seam" later; the reasoning is written down in
`packages/core/src/documents/types.ts` for exactly that reason.

**Block indices are anchors, and `splitBlocks` is their only definition.** A
quote resolves a DOM selection to a block index; an edit resolves that same
index back to text it may rewrite. Both call
`packages/core/src/content/blocks.ts`, which is why it lives in core rather than
beside the renderer. Changing how it splits changes what every existing anchor
points at, and the damage is silent — a quote pointing at block 4 and an edit
landing in block 5 both look correct until someone reads the result. The
markdown renderer must keep classifying blocks on the RAW source too: escaping
before recording offsets shifts every span by the growth of `&` → `&amp;`, and
the page still renders perfectly while every anchor is wrong.

**Cards register validator + renderer together.** `BUILTIN_CARDS` (core) and
`BUILTIN_RENDERERS` (ui) are asserted equal by
`packages/bindings/react-ui/src/cards/registry-sync.test.ts`. This exists because the reference
implementation kept them in two hand-maintained lists and a card that had a
parser but no render branch silently degraded to a "ran ✓" chip in production.
Adding a kind means editing both; the test will tell you if you forgot. Kinds
outside the built-ins have no such test, so two softer guards cover them:
`defineCardKind` (core) makes a kind's `validate` also enforce its schema's
types — every built-in uses it and `installChatPlugin` wraps plugin kinds with
it — and `CardRendererProvider` warns once in development about a registered
kind with no renderer.

---

## Bugs already found and fixed — do not reintroduce

Every one of these was caught by driving the real UI, not by reading code. Each
has a regression test now; the test names spell out the failure.

1. **Human-in-the-loop deadlock.** `awaiting-user` was collected into an array
   and yielded *after* tool execution finished. But execution waits on the user,
   who waits to see the card. Fixed with `runtime/channel.ts`, drained
   concurrently. The original test passed only because its responder resolved
   immediately — the new one refuses to answer until it has observed the event.

2. **Skills could escalate privilege.** A matched skill's `allow` list bypassed
   preset gating entirely, so any skill could hand out the executor tier just by
   naming a tool. Now: a tool with *no* preset is skill-gated (private until a
   skill surfaces it); a tool *with* a preset still requires that preset.
   Skills grant relevance; presets grant authority.

3. **`withCard()` was a dead path.** Tools can attach a card three ways — the
   explicit `card` field, `withCard()` embedding, or `ctx.emitCard()` — and
   `executeToolCall` only checked the first. Cards from the other two never
   appeared.

4. **Card payloads were re-billed every step.** Stripping happened only when the
   *next* turn rebuilt context, so within one multi-step turn every chart spec
   was resent. Now stripped before each provider call, while the event keeps the
   full payload for the UI.

5. **Interactive cards rendered twice.** `requestCard` surfaces the card, then
   the tool returned it *again* as `result.card` with a fresh id.

6. **Compaction discarded the summary it had just paid for.** A secondary trim
   walks newest-first, so the summary (oldest) went first. It is pinned now.

7. **SSE decoder state was module-level**, so two concurrent streams would
   interleave into garbage. Per-instance now.

8. **Showing the quote bar destroyed the selection it was about.** Passing a
   fresh `{__html}` object to `dangerouslySetInnerHTML` on every render makes
   React re-apply `innerHTML` even when the string is identical; that rebuilds
   every child node, and a selection living in those nodes collapses with them.
   The `Range` was right, the offsets were right, every unit test passed —
   nothing outside a real browser could see it. `inner` in
   `packages/bindings/react-ui/src/cards/Document.tsx` is memoised for IDENTITY, not for cost.

9. **A fence was anything starting with ```` ``` ````.** So a four-backtick
   block closed on the three-backtick one inside it and shattered into four
   blocks with the code stranded as prose, and a `~~~` fence was not recognised
   at all — which left the next ``` in the document opening one that ran to the
   end. Both mis-place every anchor after them while the page still renders
   plausibly. Fences now match on character and length.

---

## Things that will bite you

- **`.next` and `dist` are shared with the dev server.** Running `next build`
  while `next dev` is live corrupts the running server and the page goes blank.
  Stop the server first.
- **`tsup --clean` wipes `dist` on every rebuild.** That is why
  `@supersolutions/super-chat-ui`'s `styles.css` export points at `src/`, not `dist/` — a
  consuming dev server that compiles during the wipe fails on a missing
  stylesheet. Don't "tidy" it back into dist.
- **Next's webpack does not resolve `.js` specifiers to `.ts`** in app source.
  Inside `apps/playground/src`, import without the extension. The workspace
  packages are fine because they resolve to built `dist`.
- **Typecheck order matters.** `packages/bindings/react` and `packages/bindings/react-ui` resolve
  `@supersolutions/super-chat-core` through its built `dist`, so build core before typechecking
  them. `pnpm -r typecheck` after `pnpm build` is the safe order.
- **Some checkouts live on slow drives.** Scope searches; avoid unscoped
  recursive `find`/`du` over the repo (and its `node_modules`).
- **Still nobody has looked at these panels with human eyes.** A headless
  browser now drives them at 360/390/768/1280 and asserts that nothing overflows,
  that a message can be sent, and that touch targets are big enough — which
  is a real floor, and is not the same as design review. Proportion, rhythm
  and colour remain unexamined. Open it before trusting the visual design.
- **A top-level statement that runs at load keeps everything it touches in a consumer's bundle.** One
  `{ ...register() }` in `BUILTIN_RENDERERS` made `import { CodeBlock }` cost 40 KB gzip (it is 3 KB now).
  `/* @__PURE__ */` on a `createContext(...)` or a table built by a call helps, but a spread of a call
  does not take it back. `pnpm check:size` (in `pnpm verify`, after the build) bundles single imports
  the way an app would and fails past a budget; run it after touching an index file or a module with
  top-level work. Budgets are proposals: raise one in the same commit that says why.
- **Selection survives streaming because the live answer is morphed, not replaced.** `ProseHtml` patches
  only the block that changed (`prose-dom.ts`); anything you add to a rendered node that a morph
  must leave alone (`data-sc-new`, the action buttons) goes in its KEEP list. Putting the HTML back
  with `innerHTML` brings the old bug back, and `tests/thread.spec.ts` ("text selected while an answer streams stays selected") is what notices.
- **`pnpm test:rwd` needs a Chromium the runner can launch.** The version
  Playwright expects and the one installed here are usually different builds;
  `playwright.config.ts` points at a preinstalled binary and
  `PLAYWRIGHT_CHROMIUM_PATH` overrides it. Do not "fix" this by running
  `playwright install` in an environment that ships its own.

---

## Domain neutrality is a requirement, not a preference

This nearly went wrong and is easy to get wrong again.

The user's pipeline includes legal, marketing and "超多領域". An early draft was
built entirely around market data, and the tell was subtle: the *card kinds* were
generic, but each kind's one-line `summary` said things like "portfolio totals",
"holdings", and — for `choice` option metadata — "APR, price, size".

**Those summaries are what the model reads when choosing a card.** Not the
schemas. Industry vocabulary there skews every agent built on the kit toward that
industry. If you add a card kind, write its summary with no domain nouns in it.

The 24 kinds are grouped in `cards/builtin.ts` by what they *do*: structured data,
quantitative shape, sequence and state, prose and evidence, composition (`layout`), interactive. The
demo agent covers contract review, marketing analytics and market data through
one registry — keep it that way; it is the proof that the machinery is neutral.

`comparison` (options × criteria) is the most portable kind and the one to reach
for first. `citations` matters specifically for agents: it is what lets a reader
check the work instead of trusting a summary.

---

## Where to pick up

Since the original handoff, the roadmap items were built (file upload, thread
persistence + branching, MCP import + elicitation, the Anthropic adapter, the
memory and retrieval seams — see README's Status section), and an integration
audit fixed the seams that existed but didn't connect (loadSkill unlock,
updateCard upsert, shared playground registry, thread-switch generation guard,
job-resume routing, foreign-file degrade). What remains:

Nothing on the previous roadmap is outstanding — concurrent proxy streaming now
has a test, the REST `ThreadStore` ships, provider-native tools pass through,
and the app-state seam landed.

Responsive support landed since then (UI-SPEC Phase 5, batches M1–M3): two
container-query tiers for width, media queries for device traits, and a
phone can now hold a conversation end to end. Two things about it are worth
knowing before touching the stylesheet:

- **Width asks `@container`, not `@media`.** The kit is embedded, so a host
  can drop `Thread` into a 380px sidebar inside a 1920px window, where a
  media query answers confidently and wrongly. Device traits — touch
  targets, iOS focus zoom, safe areas — stay on `@media`, and `.sc-toasts`
  is on `@media` too because a `position: fixed` element's container really
  is the viewport.
- **An element is never its own query container.** A host rendering cards
  outside a `Thread` must declare `container-type: inline-size` on its own
  wrapper, or those cards keep desktop padding at any width. Card internals
  are fine either way.

`pnpm test:rwd` runs the browser layer: every spec in `tests/` across
360/390/768/1280 (the last a desktop regression guard, not a tier), about 280
checks in all, of which `rwd.spec.ts` itself is about 80
(`pnpm exec playwright test --list` gives the current count). It
needs Chromium; see the note in `playwright.config.ts` about pointing at a
preinstalled binary.

**Documents landed after that** (UI-SPEC Phase 6, batches N1–N6): an artifact
the user keeps, a previewer they can quote from, an edit protocol that lands
only through a diff they approved hunk by hunk, and `.eml` as the way out. Six
things to know before touching it:

- **The refusals are the feature.** Half of `applyEdits` rejects: a `find` that
  matches nothing means the model is quoting text that is not there, and one
  that matches twice means it has not said which. First-match-wins is the
  tempting fallback and the dangerous one — it puts a change somewhere nobody
  asked for and then presents it for approval as though it were intended. The
  diff reads fine, so the user says yes.
- **Undo is a checkout, never an inverse edit**, and it mints a *new* revision
  rather than rolling the number back, so an edit proposed against the undone
  text is refused instead of silently applied to text that no longer exists.
  The new revision records which one it restored (`restoredFrom`), and the next
  undo steps back from *that* — without it the second undo restored the body
  the first had just replaced. A custom `DocumentStore` has to persist the
  field and drop it on every other write; `toRevision` jumps straight to one.
- **A write that loses a race is refused, not thrown.** `editDocument` re-reads
  after the approval await: an approved diff was against the revision it was
  proposed on and does not transfer to one that moved while the review was
  open. The store's own check still closes the last gap, and its throw comes
  back as the same `stale-revision` refusal.
- **A quote belongs to the user's message, not to app-state.** app-state is
  re-read every turn (history would replay the wrong span), goes stale on the
  next selection, and is droppable under budget pressure — and dropping a
  paragraph the user deliberately highlighted loses part of what they *said*.
  It flattens into the message text; the structured form rides on `metadata`,
  which never reaches a provider. No adapter changes. Drift follows the same
  rule: with `documentStore` on the client, a quote from a revision the
  document has moved past is stamped at send time — a note in the text for
  the model, `drift` on the metadata for the UI — and never re-derived later.
  No kit component renders sent quotes yet, so the metadata half has no
  reader in the box.
- **The previewer renders and selects. It is not an editor.** No toolbar, no
  caret, no `contentEditable`. That boundary is what keeps it a component rather
  than the visual builder this document rules out. If a host wants typing, what
  the framework hands them is Markdown plus anchors.
- **`listDocuments` is what makes the rest reachable.** A docId otherwise lives
  only in the transcript, which compaction trims and a new thread never had.

**Surfaces landed after that** ([`guide/surfaces.md`](guide/surfaces.md)): an
interface the agent composes, with cards as blocks inside it. Five things to know
before touching it:

- **A surface is a card of kind `surface` with the id `surface:<surfaceId>`.** That
  is how it inherits persistence, shedding and the expired state. It is deliberately
  absent from `BUILTIN_CARDS`, so `visualize` cannot offer it.
- **State is derived from the active branch** (`foldSurfaces`). Nothing is stored
  beside the thread. Local edits are written into the newest snapshot on the path.
- **The client runs the action in the spec, never one handed to it.**
  `dispatchSurfaceAction` takes a component id. Authority is checked at the press,
  from presets and deny only: a skill's `allow` does not reach a button.
- **Button tools go through `executeToolCall`** and emit ordinary run events, so
  approvals, the transcript and metering have one path. Do not add a shortcut.
  `side: "confirm"` is enforced in that function: anything short of an explicit yes
  means the tool does not run. `confirmation: "tool"` only changes who asks.
- **Turn order depends on `callId` on the artifact part.** Its absence is what marks
  a thread saved before order existed, and those keep the old layout.

**The composer split and the experience agents landed after that** (unreleased
at the time of writing; see `CHANGELOG.md`). `<Composer/>` is now the
primitives in `composer.tsx` in their default arrangement, with identical
markup, and Counsel, Milo and SupWallet each run a real `AgentClient`
(`apps/playground/src/agent/experiences/`). Things that will surprise you:

- **SupWallet puts the card's id into the card's answer.** When an interactive
  card is answered, the runtime hands the model only the answer value as
  `visualize`'s result, not the card. The execution tool has to replace that
  exact card with its receipt, so the `supwallet-action` card answers
  `{ confirmed: true, cardId }` and the model passes the id on.
- **A reload during a run brings back only the user's message.** The client
  saves the assistant's reply when the run ends, so a page left mid-run has a
  saved turn with no reply. SupWallet says so ("interrupted before SupWallet
  answered") instead of showing an empty turn.
- **An expired card gets the kit's generic line unless its view asks otherwise.**
  `CardRenderer` used to draw that line before any custom renderer was reached,
  so SupWallet checks `card.expired` itself, outside the kit's renderer. A view
  made with `defineCardView(kind, View, { expired })` and passed to
  `CardRendererProvider`'s `cards` now draws its own expired state; the
  component gets the card with only `{ kind }` left in its spec and
  `card.action` intact. SupWallet has not been moved onto it yet.
- **Two Playwright checks fail on Windows independently of this work**; both
  fail the same way on 0.7.1 (`345c9af`). `tests/thread.spec.ts:140` (table
  copy as TSV) reads the clipboard with CRLF line ends, so the first line keeps
  a trailing `\r`; `tests/selection.spec.ts:125` fails intermittently at
  `phone-360` (the clip never reaches the composer). Don't chase them as
  regressions of the composer split.

What is genuinely open:

1. **The Gemini adapter has never met the live API.** It is built from the
   published wire format and tested against recorded shapes. Before relying on
   it, run one real turn with parallel tool calls on Gemini 4 (Hydrogen): the
   point to confirm is that the `thoughtSignature` on the first function call
   comes back on the next request and is accepted. Gemini may put the token on
   any part, so `text` and `tool-call` parts carry an optional `signature`, and
   the run events and `reduceRunEvent` carry it into the committed message. A
   committed turn holds calls, results and the answer in one assistant message;
   the Gemini mapper assigns roles per part so results land in a user turn.
   `signature-persistence.test.ts` (client) proves the whole path: stream →
   collector → run events → reducer → commit → JSON store → reload → resend.
   Not covered: the Files API upload, Vertex AI, and grounding or
   code-execution records in stream mode (`generate` keeps them as artifacts;
   a stream has no event for them).

   **Boundary:** the adapter translates the wire and holds no model knowledge.
   `reasoning.effort` goes out as `thinkingLevel` unchanged; a model that
   refuses a level answers with its own 400. Mapping an effort to what a given
   model accepts (Gemini 4 refuses `minimal`; Neon and Hydrogen add `xhigh`) is
   the Super Router's job — the router package does none of it today (see
   below). `listModels()` reads `GET /models` and has no built-in fallback.

   **Structured output field, unconfirmed:** the adapter sends
   `generationConfig.responseMimeType` + `responseJsonSchema`. In December 2026
   the official structured-output guide's REST example uses
   `generationConfig.responseFormat.text` (`{ mimeType: "APPLICATION_JSON",
   schema }`), and `responseJsonSchema` appears only in the SDK samples; the API
   reference's GenerationConfig entry could not be read in full. The SDKs
   serialize `responseJsonSchema` onto the same REST wire, so it is very likely
   still accepted, but that is not confirmed. If a live call rejects it, switch
   `buildGeminiRequest` to `responseFormat.text`.

   **For the Super Router** (not done in the chat kit, on purpose):
   `packages/integrations/router` sends only `service`, messages, tools and
   `max_output_tokens`; it forwards no reasoning settings and declares
   `reasoning: false`, so there is no capability normalization there yet. What
   belongs on the router side: per-model accepted thinking levels and defaults
   (and mapping a normalized effort onto them), per-model sampling parameters
   a model rejects (OpenAI reasoning models and Anthropic Opus 4.7+ reject
   `temperature`/`top_p`), and the model catalogue itself.
2. **Nobody has driven the app-state or documents panels against a live model.**
   The demo transport is scripted, so the board actions and the document tools
   are exercised by tests and by hand — not by an actual model deciding to call
   them. For documents specifically, whether the outline is a good enough map to
   steer by is a question only a real model answers.
3. **Layer 3 (real device) is still unrun**, and nobody has looked at the
   document surfaces with human eyes. iOS's native selection UI fighting the
   quote affordance is the known high-risk item — the classic "fine on desktop,
   unusable on a phone" shape.


Deliberately *not* done, and worth leaving alone unless asked: multi-agent
orchestration and any kind of visual builder. (`createSubAgentTool` is not that:
one task, one level, one answer back, as an ordinary tool. It exists so long
reading stays out of the caller's context. Roles, shared memory, handoffs and
nesting stay out.) The framework's value is that it
is a library with sharp edges in the right places. (This list once also named a
plugin system. One has since been built on the shared `super-protocol`
contract: `packages/integrations/plugin` installs a `ChatPlugin`'s tools and
card kinds; see [`guide/integrations.md`](guide/integrations.md).)

---

## Reference material

Read for landscape rather than code: Open WebUI's tools/functions/knowledge
split, and LibreChat's multi-provider handling.

Five rules carried in from earlier production work. Reread them before changing
the registry, skills, or card dispatch — each one is load-bearing:

- provider-resolve is a single source of truth, never re-derived per call site;
- presets are explicit allowlists, never blocklists;
- skills are alias-matched and retrievable, not one system-prompt blob;
- `CardBoundary` isolates a failing renderer, so one bad card cannot take the
  whole thread down with it;
- actionable cards are never collapsed — a hidden form is an unreachable form.

The card *registry* exists because of the obvious alternative's failure mode: a
hand-maintained if-chain dispatching on card kind drifts as kinds are added,
until one silently degrades to a "ran ✓" chip and nobody notices for a month.
