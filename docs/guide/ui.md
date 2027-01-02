# Make the transcript yours

What the UI package lets a host decide, without wrapping it. Each section is one decision and the
smallest code that makes it. Everything here is exported from `@supersolutions/super-chat-ui`, and
the pieces that matter to size also from a subpath (see the last section).

## Say it in your language

Every word the kit writes (buttons, status lines, card chrome, errors) comes from one table, `Labels`.
English is the default; `zhTW` is a preset; a host overrides any subset, and providers nest.

```tsx
import { LabelsProvider, zhTW } from "@supersolutions/super-chat-ui";

<LabelsProvider labels={zhTW}>
  <LabelsProvider labels={{ send: "Ask" }}>{/* a panel that says "Ask" in zh-TW otherwise */}
    <Thread />
  </LabelsProvider>
</LabelsProvider>
```

Parametrised strings are functions (`thoughtFor(seconds)` receives only the number, and the label owns the
unit), so a language with a different word order or plural rule needs no string surgery. The zh-TW preset is
a first translation: improve it by overriding, or send a fix.

## Markdown: what it does and the three slots

The renderer handles what models write: headings, lists (including task lists), tables with alignment,
fenced code, block quotes, links, images, inline code, strikethrough. A `<br>` inside a table cell is a line break
(Markdown has no other way to write one there); it is the only HTML tag read, and only there. Four
choices are the host's, through `MarkdownProvider`:

```tsx
import { MarkdownProvider } from "@supersolutions/super-chat-ui";

<MarkdownProvider
  highlight={(code, lang) => myHighlighter(code, lang)} // HTML for the inside of <code>, or undefined
  math={(tex, display) => katex.renderToString(tex, { displayMode: display })}
  images="embed"
  autolink={(text) => findTickers(text)} // [{ start, end, href }]
>
  <Thread />
</MarkdownProvider>
```

- **`highlight`.** Default is a small built-in tokenizer (JS/TS, Python, JSON, shell, SQL, HTML/CSS, YAML, diff)
  of about two kilobytes. Pass highlight.js, Shiki or anything that turns code into HTML to replace it, or
  `false` for plain code. Super Chat bundles none of them.
- **`math`.** Off by default, so `$5 and $6` is never mistaken for maths. Pass a typesetter and `$…$` and
  `$$…$$` are handed to it. Its output is inserted as HTML, so give it one that escapes.
- **`images`.** `"link"` (default) shows an image as a link and fetches nothing, because an `<img>` sends the
  reader's address to whoever the model named. `"embed"` loads them. There is no list of allowed origins to
  configure: a host that wants one decides inside its own `embed` path.

- **`autolink`.** A function `(text) => [{ start, end, href }]` that finds your own words in the running text
  (a statute and its article, a ticket number, a ticker) and makes them links, so the model does not have to write
  them. It reads the text between code, links and maths, never inside them. A match that is out of range, overlaps
  another or has a destination that is not `http(s)` is ignored, and a matcher that throws changes nothing. The
  link is `<a class="sc-autolink" href target="_blank">`: a host that wants a click to open something in its own
  page (a side panel, say) listens for clicks on `.sc-autolink` and calls `preventDefault`; a click it does not
  answer still opens the destination.

Pass functions that are stable between renders (define them outside the component): a new function starts a
streamed answer over.

Every fenced block gets a copy button; every table gets copy as TSV (pastes into a spreadsheet) and copy as
Markdown. Their words are labels like any other.

## Starting points

`Thread` shows an empty state (a title, one line, your suggestions) until the first message. Nothing is
invented: you supply every prompt.

```tsx
<Thread suggestions={["Summarise this contract", { label: "Find risks", prompt: "List the main risks in clause 3." }]} />
<Thread empty={<MyWelcome />} />   // your own
<Thread empty={null} />            // none
```

`Suggestions` is the same list, usable on its own (under the composer, after an answer), with `onPick` to
override what pressing one does.

## Attachments the host can bound

```tsx
<Composer accept="image/*,application/pdf" maxFileBytes={2 * 1024 * 1024} />
```

A file that is the wrong type or too large is not attached silently: it is listed under the composer
(`role="alert"`) with the reason, in the active language. Editing a sent message keeps its attachments.

## A composer in your own layout

`Composer` is a set of primitives in one arrangement: `<Composer/>` renders them in its default layout with the
same markup it always had. A host that wants another arrangement (a one-line
`<input>` in a header, an icon for send) keeps the rules by using the primitives, or only the hook, instead
of writing its own `<form>`.

```tsx
import { Composer } from "@supersolutions/super-chat-ui";

<Composer.Root maxInputTokens={8000}>
  <Composer.Quotes />
  <Composer.Attachments />
  <Composer.Input placeholder="Ask Milo" />
  <Composer.Send>↑</Composer.Send>
  <Composer.Stop />
</Composer.Root>
```

`Root` and `Input` alone can send: Enter submits, and so does the form. Each primitive reads the composer from
`Root` and draws nothing when it has nothing to show (`Stop` while idle, `Send` during a run, `Quotes` with no
quote). They are also named exports (`ComposerRoot`, `ComposerInput`, …), which is the form to use from a
React Server Component, where `Composer.Root` cannot be reached.

| Primitive | Draws |
| --- | --- |
| `Root` | The `<form class="sc-composer">`: submits, takes dropped files, provides the composer. Takes the hook's options, a `className`, or a `composer` from your own `useComposer()` |
| `Input` | The `<textarea>`: Enter sends, Shift+Enter breaks the line, `/` and `@` open the menu, pasted files attach |
| `RichInput` | The same field as a contenteditable, where a picked `/skill` or `@tool` is a chip that deletes as one unit. Use it or `Input`, not both |
| `Suggest` | The `/` skills and `@` tools menu |
| `Clips`, `Quotes` | What the next message carries from a selection or a document |
| `Attachments`, `Rejected` | The files waiting, and the ones refused with the reason (`role="alert"`) |
| `AttachButton` | The file picker |
| `TokenCount` | The estimate, once past 400 tokens; negative past `maxInputTokens` |
| `Send`, `Stop` | One or the other, never both. `Stop` is disabled once pressed |
| `ModelPicker`, `Toggles` | The model list and capability chips; props only, as on `Composer` |

`useComposer(options)` is the same thing with no markup, for a host that draws every element itself. It needs an
`AgentProvider` above it and returns the state (`value`, `canSend`, `running`, `stopping`, `attachments`,
`rejected`, `quotes`, `suggestions`, `tokens`, `overLimit`) and props to spread:

```tsx
const c = useComposer({ accept: "image/*" });
<form {...c.rootProps}>
  <input {...c.inputProps} />
  <input {...c.fileInputProps} hidden />
  <button disabled={!c.canSend}>Send</button>
</form>
```

Options are `Composer`'s (`maxInputTokens`, `onAttachFile`, `accept`, `maxFileBytes`) plus `value` and
`onValueChange` to own the text, and `quoteBus` and `clipBus` to read buses other than the providers above.
What it keeps for you, so a hand-written composer does not lose it:

- **IME.** The Enter that confirms a Bopomofo or Japanese candidate does not send, and the Esc that closes the
  candidate window does not stop the run (`isComposing`, and Safari's `keyCode` 229).
- **The menu owns its keys.** While `/` or `@` has matches, the arrows move, Enter and Tab complete, Esc closes;
  none of them sends or stops.
- **Esc stops a run; ArrowUp in an empty box recalls the last message you sent.**
- **A send takes everything with it.** Quotes are cleared and clips taken before the run starts, so nothing is
  sent twice; the text, files and refusals are cleared; a grown textarea goes back to its base height. A text
  field that is an `<input>` is never resized.
- **Nothing is sent that should not be:** not empty or whitespace, not past `maxInputTokens`, not during a run.
  A quote, a clip or a file alone is a send.
- **Files.** Held to `accept` and `maxFileBytes` with a reason for each refusal; the same file twice is one. With
  `onAttachFile` the host stages files on the client and the composer only lists them, so it never inlines them
  a second time.

### Chips in the text: `Composer.RichInput`

`RichInput` takes `Input`'s place when a picked skill or tool should stay visible as a chip rather than
turn into `/legal` text. It keeps every rule above (it hands its keys to the composer's own), and adds what a
contenteditable needs:

```tsx
<Composer.Root>
  <Composer.Suggest />
  <Composer.RichInput placeholder="Type / for a skill or @ for a tool" />
  <Composer.Send />
  <Composer.Stop />
</Composer.Root>
```

- **What is sent is text.** `value` is the editor as plain text: a chip is its `text` (by default `/id`, the
  same as `Input` would have inserted), a line break is `\n`. Clearing `value` (a send) or setting it (ArrowUp
  recall, your own `value`) rewrites the editor.
- **IME.** While a Bopomofo, Cangjie, pinyin or kana candidate window is open, no key is passed on, the menu
  does not open and the editor is never rewritten. It checks `isComposing`, Safari's `keyCode` 229 and its own
  `compositionstart`/`compositionend`, because not every browser sets the first two on every key.
- **Paste and drop are plain text.** HTML from a page arrives as its text, never as markup or as a chip;
  pasted or dropped files go to the composer's files, once. Ctrl/Cmd+B, I and U do nothing.
- **Screen readers** get a `textbox` with `aria-multiline`, named by the placeholder (in the active language
  when you give none), `aria-autocomplete="list"` while a trigger can open the menu, and `aria-disabled` when
  `disabled`. Each chip's remove button is named.

Props: `placeholder`, `className` (default `sc-composer__input sc-composer__rich`), `triggers` (default
`["/", "@"]`, `[]` for none), `chip(item, trigger)` to choose a chip's `label` and `text`, `disabled`, and
`handleRef` for `insertChip`, `setText`, `chips()` and `focus()` from outside.

The primitives do not need a thread. `ComposerProvider value={state}` gives them a `ComposerState` you built
yourself, sending through your own callback; the two optional members a rich field uses are `setTrigger` (it
reports the trigger at its caret) and `attachField` (it inserts the pick itself).

### `AgentInput` is deprecated

`AgentInput` (`/agent`) is now `Composer.RichInput` inside its own layout (the `+` menu, the palette, the model
picker, "improve"), fed through `ComposerProvider` from its props. Its props, markup and classes are
unchanged and it stays exported until a major release. What changed is what the shared rules fixed: the Enter
that confirms an IME candidate no longer submits, Esc stops a run when `onStop` is given, a Shift+Enter line
break is kept in the submitted text, a paste is plain text, and a pasted file goes to `onAttach`. New code
should use the primitives.

## Ratings, extra controls, error text

```tsx
<Thread
  onFeedback={(message, value) => save(message.id, value)}      // "up" | "down" | null
  actions={(message, markdownSource) => <button>Share</button>} // beside copy and regenerate
  formatError={(error) => myFriendlyText(error)}                // what a failed turn shows
  onOpenMemory={(key) => openMemoryScreen(key)}                 // the "Remembered" note opens it
/>
```

The thumbs are `aria-pressed` toggles. Without `onFeedback` they are not drawn: the kit does not imply a
rating goes anywhere. To ask why, give `Thread` a `feedbackForm`. Pressing the down thumb then opens a small form under the answer: reasons the host
lists, an optional note, and (only if the host supplies the words) a checkbox that lets the team read this question and
answer. Pressing the thumb again takes the rating back. `onFeedback` gets a third argument with what the reader said, already
cleaned by `normalizeFeedback` (a good rating carries nothing, `share` is true only when ticked, the note is cut to
`FEEDBACK_NOTE_LIMIT`). It may return a promise: if it rejects, the rating goes back and the form shows the error.

```tsx
<Thread
  feedbackForm={{
    reasons: [{ key: "wrong", label: "Wrong" }, { key: "source", label: "Sources do not support it" }],
    share: { label: "The team may read this question and answer" },
  }}
  onFeedback={async (message, value, detail) => await save(message.id, value, detail)}
/>
```

Without `feedbackForm` the thumbs behave as before. Where the detail goes is the host's; the kit does not send it anywhere.

`Copy` copies the answer's Markdown source, not its rendered text. A turn that called
`remember` shows a small "Remembered" or "Forgot" note; with `onOpenMemory` it opens your memory screen
([Context: memory](context.md#memory-the-person-can-see-and-change)).

## Point words at a source

A citations card may give itself an `id` and each of its items one (both optional, so older cards still
validate). The model is told to write `[[1]](ref:<card id>?cite=<item id or its number>)`; in the
transcript that is a numbered marker that, on hover, focus or click, points at the item. It uses the same
card-ref mechanism as everything in [Connecting Router, Chart and Editor](integrations.md#make-words-point-at-a-card):
`Thread` installs `builtinCardRefHost` when nothing above it provides a host, and `chainCardRefHosts` joins
it with another, so a chart link and a citation link can live in one answer.

```tsx
import { CardRefProvider, builtinCardRefHost, chainCardRefHosts } from "@supersolutions/super-chat-ui";
import { pluginCardRefHost } from "@supersolutions/super-chat-plugin";

<CardRefProvider host={chainCardRefHosts(builtinCardRefHost, pluginCardRefHost)}>
  <Thread />
</CardRefProvider>
```

A marker whose card is not mounted (an old turn, a card the user closed) reads as plain text with the reason
as its tooltip.

### Check that the markers point at something

A model can write a marker for a source that is not there, or list one that nothing looked up. `checkCitations` reads
the thread and says which; what you do about it is yours.

```ts
import { checkCitations, type BeforeFinish } from "@supersolutions/super-harness-core";

const beforeFinish: BeforeFinish = ({ text, messages }) => {
  const { invalid, unverified } = checkCitations(text, messages, {
    known: (source) => lookedUp.has(source.url ?? ""),   // what your tools and retrieval returned
  });
  if (!invalid.length && !unverified.length) return;
  return { action: "nudge", message: "Some citations do not match a source you looked up. Fix or remove them." };
};
```

`invalid` is markers with no card or no source behind them; `unverified` is sources on this turn's cards (or behind a
marker) that `known` rejected. It cannot tell whether a source says what the sentence claims.

## How a tool call reads

By default a call shows the tool's name. A tool can say how it reads:

```ts
const search: ToolDefinition = {
  name: "search_precedent",
  // ...
  display: {
    label: (input) => `Search “${(input as { query: string }).query}”`,
    summary: (output) => `${(output as { hits: unknown[] }).hits.length} results`,
  },
};
```

Both functions are optional, run inside a guard (a throw falls back to the name), and are clamped to 140
characters. The tool's real name stays in the row's tooltip.

## Reading and look

| Token | Default | What it does |
| --- | --- | --- |
| `--sc-measure` | `72ch` | Widest a paragraph, list or heading gets, so long lines stay readable on a wide column |
| `--sc-density` / `[data-sc-density="compact"]` | `1` / `0.7` | Vertical rhythm between blocks and messages |
| `--sc-fade-in` | `0ms` | A block arriving while an answer streams fades in over this long. Off by default; ignored when the reader prefers reduced motion |
| `--sc-fs-h2`, `--sc-fs-h3` | `19px`, `17px` | The heading ramp (`#` renders as `h2`: a chat answer is never the page's `h1`) |

The stylesheet also answers `forced-colors: active` (Windows high contrast): borders, focus rings, the
selected and pointed states and the thumbs keep a visible outline instead of relying on colour.

## Red for up

Candles and the change under a stat are green for a rise and red for a fall. Markets in Taiwan, China and Japan read
them the other way round: set the two variables and only those change. Errors, success marks and danger buttons keep
their colours.

```css
:root {
  --sc-rise: var(--sc-negative);
  --sc-fall: var(--sc-positive);
}
```

## What a screen reader gets

The transcript is `role="log"` and says `aria-busy` while a turn streams; a polite live region announces
that an answer started and finished (not each token). Controls that were icons now have names. The
streamed answer renders block by block and only touches the block that changed, which is also why a reader
can select text in an answer that is still arriving.

## Weight of what you import

A bundler can only drop what it can prove is unused, and it could not here. This now holds, and
`pnpm check:size` (part of `pnpm verify`) fails when it stops being true. Gzip sizes of one import, React
and super-protocol external, minified:

| Import | Before 0.5 | Now |
| --- | --- | --- |
| `{ CodeBlock }` | 40.1 KB | 3.0 KB |
| `{ Thread, Composer }` | 51.5 KB | 35.7 KB |
| `{ renderMarkdown }` (ui-core) | 5.2 KB | 8.1 KB (adds the highlighter, task lists, maths and image handling) |
| `styles.css` as served | 32.7 KB | 36.1 KB |

Subpaths for the parts you may want without the rest: `/cards` (every card renderer, lazily registered),
`/agent`, `/surfaces`, `/labels`. The budgets in `scripts/check-size.mjs` are proposals; change one in the
same commit that says why.
