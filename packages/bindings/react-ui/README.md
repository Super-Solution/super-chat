# @supersolutions/super-chat-ui

Card renderers and chat primitives for [@supersolutions/super-harness-core](../../core/README.md) +
[@supersolutions/super-chat-react](../react/README.md). Ships a self-contained plain-CSS
baseline — no Tailwind, no preprocessor, no build step imposed on the host.

Part of the [superchat](../../../README.md) monorepo. Design tokens, breakpoints,
theming and the full component spec live in
[../../../docs/UI-SPEC.md](../../../docs/UI-SPEC.md); load-bearing decisions are in
[../../../docs/HANDOFF.md](../../../docs/HANDOFF.md).

## What's in here

- `Thread.tsx` — the main chat surface: message list, composer, live streaming turn.
- `cards/` — one renderer per built-in card kind (table, chart, funnel, diff, confirm, …), registered in `cards/index.ts` and validated against `@supersolutions/super-harness-core`'s `BUILTIN_CARDS` (`cards/registry-sync.test.ts` keeps the two in sync).
- `cards/Card.tsx` — the card primitives (`Card.Root`, `.Header`, `.Prompt`, `.Body`, `.Caption`, `.Actions`, `.Footnote`, `.Provenance`) every built-in renderer is drawn with; `cards/define-card-view.ts` — `defineCardView`, a custom kind and its view in one place ([guide](../../../docs/guide/custom-cards.md)); `cards/Layout.tsx` — the `layout` kind's view; `card-source.tsx` / `card-source-provider.tsx` — refreshing a bound card (`CardSourceProvider`); `cards/CardCatalog.tsx` — `CardCatalog`, every registered kind drawn from a sample.
- `renderer-registry.tsx` — the `CardRenderer` dispatch + provider for host-supplied renderer overrides and `defineCardView` views (`cards`).
- `panel.tsx` — the side panel: `ChatPanelProvider`, `ChatPanel`, `useChatPanel` and the line a panel card leaves in the thread ([guide](../../../docs/guide/panel.md)).
- `labels.tsx`, `markdown-options.tsx`, `Suggestions.tsx`, `card-ref-targets.tsx` — the host's say: every word the kit writes (`LabelsProvider`, `zhTW`), the Markdown highlighter/maths/images slots (`MarkdownProvider`), starting prompts and the empty state, and the citation marker host ([guide](../../../docs/guide/ui.md)).
- `entry-cards.ts`, `entry-agent.ts`, `entry-surfaces.ts`, `entry-labels.ts` — the subpaths `/cards`, `/agent`, `/surfaces`, `/labels`: take only the part you use. `pnpm check:size` budgets what a single import costs.
- `memory.tsx` — the memory screen: `MemoryPanel` (list, edit, delete, clear all, undo; a quiet "Edited by you" / "Preset" / "Shared" beside a fact the model did not write, and no buttons on shared facts), the headless `useMemoryManager`, and the "Remembered" / "Forgot" note `Thread` shows beside an answer whose turn called `remember` (`Thread`'s `onOpenMemory` makes it open the screen) ([guide](../../../docs/guide/context.md#memory-the-person-can-see-and-change)).
- `ContextInspector.tsx` — renders a context-build trace (what was included/truncated/dropped and why).
- Markdown, `format.ts`, `export.ts` live in `@supersolutions/super-chat-ui-core` — supporting utilities for message rendering and card export.
- `styles.css` — the token baseline. Import it from source (`@supersolutions/super-chat-ui/styles.css`), not from `dist`.
- `mobile-agent` — framework-neutral action, model-selection, loading and Orb
  contracts for native ports.
- `mobile-agent/react-native` — RN-specific window-class, small-screen,
  accessibility and skeleton recipes. Neither entry forces an animation or
  navigation library; see [MOBILE-AGENT.md](MOBILE-AGENT.md).

## Install

```bash
pnpm add @supersolutions/super-harness-core @supersolutions/super-chat-react @supersolutions/super-chat-ui
```

```ts
import "@supersolutions/super-chat-ui/styles.css";
```

Native hosts should import only the portable contract entry:

```ts
import {
  SUPERCHAT_MOBILE_AGENT_ACTIONS,
  SUPERCHAT_MOBILE_AGENT_ORB,
} from "@supersolutions/super-chat-ui/mobile-agent";

import {
  resolveSuperChatMobileAgentRNLayout,
  resolveSuperChatMobileAgentRNSkeleton,
} from "@supersolutions/super-chat-ui/mobile-agent/react-native";
```

## Loading states

`LiveTurn` distinguishes uncertain prose from predictable output geometry:

- streamed prose renders real text with a steady caret while deltas arrive and
  blinks only after a 420 ms quiet gap;
- a tool with `ToolDefinition.loading` gets a delayed, kind-specific card
  skeleton in a stable `callId` slot;
- generated media keeps that slot through the provider response, then retains a
  media skeleton until image decode or audio/video metadata completes;
- `prefers-reduced-motion` keeps the status and geometry but stops the shimmer,
  blink, and decode fade.

Use `CardSkeleton` directly for host-managed work. Pass `hint.kind` as `media`,
`chart`, `table`, `document`, or `generic`; include a real media `count` and
`aspectRatio` whenever the request already determines them.

## Develop

```bash
pnpm --filter @supersolutions/super-chat-ui build       # tsup, emits dist/
pnpm --filter @supersolutions/super-chat-ui typecheck   # tsc --noEmit
pnpm vitest run packages/bindings/react-ui             # unit tests (jsdom — no real layout)
pnpm test:rwd                           # Playwright — real layout at 360/390/768/1280px
```
