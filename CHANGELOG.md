# Changelog

## Unreleased

### Added

- **`Composer.RichInput` and `ComposerProvider`** (`@supersolutions/super-chat-ui`, also from `/agent`). `ComposerRichInput` (`Composer.RichInput`) is the composer's text field as a contenteditable: a `/skill` or `@tool` picked from `Composer.Suggest` becomes a chip that deletes as one unit, and `value` holds the editor as plain text (a chip as its `text`, by default `/id`; a line break as `\n`). Its keys go to the composer's own rules, so IME, menu, send, Esc and recall behave as in `Composer.Input`; while an IME composes it also holds every key, never opens the menu and never rewrites the editor (it tracks `compositionstart`/`compositionend` as well as `isComposing` and `keyCode` 229). Paste and drop are plain text only, files from either go to `addFiles` once, and Ctrl/Cmd+B, I and U do nothing. It is a `textbox` with `aria-multiline`, named by its placeholder, with `aria-autocomplete="list"` and `aria-disabled`. Props: `placeholder`, `className`, `triggers`, `chip`, `disabled`, `handleRef` (`insertChip`, `setText`, `chips`, `focus`). `ComposerProvider` gives the primitives a `ComposerState` built by the host, with no `AgentProvider`. `ComposerState` gains two optional members a rich field uses, `setTrigger` and `attachField`; `useComposer` provides both. See `docs/guide/ui.md`.
- **A repeated-call guard for `runAgent`** (`@supersolutions/super-chat-core`, `-client`). `repeatGuard: true` blocks a tool call the model already made in the run with the same input (key order ignored), a failed or declined one included: the call is not run and not asked about, the model reads a `denied` result telling it to use the earlier one or change the arguments, and a new `repeat-blocked` run event (`callId`, `name`, `input`, `count`) goes out just before it; `reduceRunEvent` keeps them in `RunState.repeats`. `{ maxIdentical: n }` lets `n` identical calls through first. Off by default; `AgentClient` takes the same option. With `consecutiveFailures` in `stopWhen`, a run that keeps repeating itself ends instead of using up `maxSteps`. This is Super Protocol's `repeat-guard` feature, and its shared conformance cases now run.
- **Checkpoint and resume for `runAgent`** (`@supersolutions/super-chat-core`). `onCheckpoint(checkpoint)` receives the run's state as plain JSON after every change (a step starts, tools are dispatched, a result or an approval arrives, a card starts waiting). `resume: checkpoint`, with the same `messages` and config, continues the run in a new process: it emits `run-resumed` instead of `run-start` and repeats no event, asks the model again for an unfinished step, runs again only the tools with no recorded result (same `callId`, for idempotency), runs an already approved confirm tool without asking again, and announces a card still waiting with `awaiting-user`. `checkpoint.state` is Super Protocol's agent-loop state v0; usage, stop-condition streaks (`StopCondition.memory`) and the repeat guard's history survive. A checkpoint of another version or phase is refused before anything is emitted. All shared checkpoint conformance cases run, each as two processes. See `docs/guide/server-run.md`.
- **`engines`** in every package manifest: Node 20 or later (`@supersolutions/super-chat-*`, the apps and examples). A test keeps them equal to the root's.
- **Visual regression baselines** (repository only). `pnpm test:visual` compares screenshots of the playground's cards, run page and memory panel at desktop and mobile, light and dark, with committed baselines; `pnpm test:visual:update` rewrites them. Fonts, clock, storage, motion and replies are pinned. Not part of `pnpm verify`; see `tests/visual/README.md`.

### Deprecated

- **`AgentInput`** (`@supersolutions/super-chat-ui`, `/agent`). It is rebuilt on the primitives (`Composer.RichInput` in its own layout, fed through `ComposerProvider`) with the same props, markup and classes, and stays exported until a major release. Through the shared rules: the Enter that confirms an IME candidate (zh-TW Bopomofo, Japanese) no longer submits, Esc stops a run when `onStop` is given, a Shift+Enter line break is kept in the submitted text, a paste arrives as plain text, and a pasted or dropped file goes to `onAttach`. The playground's agent surfaces page shows both.

### Documentation

- **The roadmap is on main** (docs only). `docs/ROADMAP.md` (in Chinese) moves over from the `kit-v04` branch and is brought up to 0.9.0: each item says whether it is done (and in which release), in progress, next, waiting on a decision, or waiting on a real model or device, and a new Memory section lists what 0.8.0 and 0.9.0 shipped and what is being built. The v0.4, v0.5 and v0.6 headings are milestone names from before the version reset, not npm versions. The handoff's release checkpoint now says 0.9.0 and links the roadmap, as do `docs/README.md` and `llms.txt`.

## 0.9.0

### Added

- **Memory presets, seeds, scopes and export/import** (`@supersolutions/super-chat-core`, `-ui-core`, `-ui`). `memoryPreset("preferences" | "companion" | "readonly", { store, source?, remember?, recall?, skill? })` returns `{ source, tools, toolNames, skills }`, named consistently, for the host to put in its `ContextBuilder`, `ToolRegistry` (under the tier it chooses) and `SkillRegistry`; memory is not an `AgentClient` option because the client takes those registries already built. `createMemoryMemoryStore` and `createLocalMemoryStore` take `seed`, written once into a store that has never been written, so an edit or a clear is never undone; `seedMemory(store, seed, vars?)` does the same for any store while it is empty. `scopedMemoryStore({ scope, create, shared? })` gives `vars` a meaning: one store per scope (user, workspace, agent), writes without a scope throw, and an optional `shared` store is a read-only layer listed under each scope's facts. `exportMemory(store, vars?)` returns `{ format: "superchat.memory", version: 1, exportedAt, entries }`; `importMemory(store, snapshot, { mode: "merge" | "replace", vars })` validates it, keeps the newer fact on merge, and keeps timestamps through `restore`. `createMemorySource` takes `header`, `footer`, `format(entries, input)` and `rank(entries, input)` (`rankMemoryByQuery` is a small lexical one; `memoryLine` is the default line). `createRememberTool` takes `name`, `description`, `maxKeyChars`, `maxValueChars`, `allowKeys` (a list, sent as the key's `enum`, or a validator), `forget: false` and `requireApproval` (`side: "confirm"`). New `createRecallTool` (`recallMemory`, a read). `MemoryEntry` gains an optional `source` (`"model" | "user" | "seed" | "shared"`), written through an optional fourth `set` argument and kept by `restore`; `MemoryPanel` shows it as a quiet word beside the time (new label `memorySource`, with zh-TW), draws shared facts without buttons, and "clear all" leaves them. Without the new options everything behaves as before; a host store whose `set` takes three arguments still type-checks. The playground's run page uses the `preferences` preset and Milo uses `companion` with a seeded store. See `docs/guide/context.md`.

## 0.8.0

### Added

- **A Gemini adapter** (`@supersolutions/super-chat-core`, also at `/gemini`). `createGeminiProvider` speaks the Gemini API's `generateContent` and SSE `streamGenerateContent`, and `GEMINI_OFFICIAL_PROFILE` with protocol `"gemini-generate"` builds it from a profile. Tool schemas go out as full JSON Schema (`parametersJsonSchema`). A `thoughtSignature` on any part (function call, thought or text, including an empty-text part) is kept and sent back exactly as received. A call Gemini sent without an id gets a local one that is never sent back. `reasoning.effort` goes out as `thinkingLevel` with its value unchanged. The adapter holds no knowledge of which model accepts which level, and never sends the deprecated `thinkingBudget`. `listModels()` reads the live list from `GET /models` (every page, each with its own timeout) and throws when that call fails or the list does not end within 20 pages. A bad key (a 400 with `API_KEY_INVALID`) is an `auth` error and "input token count exceeds the maximum" is `context-length`, so compaction recovery fires. When a signed call of a parallel step has no result and is dropped from history, its siblings go too, so none is sent without the batch's signature. The proxy handler drops a client's own `?key=` for this auth style. Other providers' adapters do not send an empty text part, so switching provider mid-thread cannot 400. There is no built-in model list, so a proxy needs `GET /models` allowed for it. The direct transport and the proxy handler take `authStyle: "x-goog-api-key"`. It is tested against recorded wire shapes, not yet against the live API.
- **Replay signatures survive into saved history** (`@supersolutions/super-chat-core`). An optional `signature` on `text` and `tool-call` parts, on the `text-delta` and `tool-call-end` stream events, and on the `text-delta`, `reasoning-delta` and `tool-call` run events. `reduceRunEvent` keeps them, so the message a client commits can send them back on later turns. A signed text delta starts its own part rather than merging into earlier text, and an unsigned delta never joins a signed part. Before this, the committed message dropped every signature, Anthropic's thinking signatures included. The OpenAI adapter ignores them.
- **The proxy handler can bound the wait for a provider's answer** (`@supersolutions/super-chat-server`). `createProxyHandler({ upstreamTimeoutMs })` aborts the upstream call when no response headers arrive in time and answers `504` with the usual `{ "error": { "message" } }` body; `onRequest` sees `status: 504`. The timer stops when headers arrive, so a long stream is never cut. It is off by default; a value that is not a positive finite number, or is above 2147483647 ms (the most `setTimeout` honours), throws a `RangeError` when the handler is created. The server README now says that rate limiting and quota belong in `authorize`, which runs before anything is forwarded and can return a `429`.
- **`defineCardKind(def)` and `CardKindInput`** (`@supersolutions/super-chat-core`). A custom card kind's `validate` now also enforces the types its `schema` declares, after the kind's own `validate` (whose error wins), so `rows: [null]` comes back to the model as a fixable error instead of reaching a renderer. `validate` may be left out when the schema's types are the whole check. Every built-in kind is defined with it; `installChatPlugin` wraps plugin kinds with it (`@supersolutions/super-chat-plugin`), and a kind already defined is not checked twice.
- **A missing renderer is named when the provider mounts, not when the card first arrives** (`@supersolutions/super-chat-ui`). In development, `CardRendererProvider` warns once per kind about registered card kinds that have no renderer. Production builds say nothing.
- **Custom and plugin cards on React Native** (`@supersolutions/super-chat-react-native`). `CardRegistryProvider` and `CardHost` take `cards`, the registry the kinds were registered in (defaulting to the agent client's), so a non-built-in kind's validator and `interactive` flag apply as on the web.
- **A memory screen, and a note in the conversation when the model remembers or forgets** (`@supersolutions/super-chat-core`, `-ui-core`, `-ui`). `MemoryStore` gains two optional methods: `subscribe(listener)`, so a screen lists again when anything writes (the model, or another tab for `createLocalMemoryStore`), and `restore(entries)`, which puts facts back with their own `updatedAt`. Both built-in stores have them; a host's own store without them keeps working. `MemoryPanel` lists the facts newest first with their time, edits one in place, deletes one, clears all, and undoes either kind of delete; `useMemoryManager` is the same with no markup, and `createMemoryManager` (ui-core) the same without React. A turn whose `remember` call saved or forgot a fact shows a "Remembered" or "Forgot" note beside its answer (`MemoryNotes`); `Thread`'s new `onOpenMemory` (also on `MessageView` and `LiveTurn`) makes the note open the host's memory screen at that fact. New labels `memory*`, with zh-TW. The playground's run panel has a Memory sheet, and its scripted transport answers "Remember that…" and "Forget…" with the real `remember` tool. See `docs/guide/context.md`.
- **`useComposer()` and composer primitives** (`@supersolutions/super-chat-ui`). `ComposerRoot`, `ComposerInput`, `ComposerSuggest`, `ComposerClips`, `ComposerQuotes`, `ComposerRejected`, `ComposerAttachments`, `ComposerAttachButton`, `ComposerTokenCount`, `ComposerSend`, `ComposerStop`, `ComposerModelPicker` and `ComposerToggles` (also as `Composer.Root` and so on) let a host arrange its own composer and keep the IME, menu, Esc, recall, file and send rules; `useComposer()` gives the same with no markup. `<Composer/>` is those primitives in the default arrangement, with identical markup. New options: `value` / `onValueChange` to own the text, `quoteBus` / `clipBus` to read buses other than the providers above. See `docs/guide/ui.md`.

### Changed

- **The router provider no longer caps output at 8192** (`@supersolutions/super-chat-router`). `createSuperRouterProvider` sent at most 8192 `max_output_tokens` on every call, so long answers were cut there even when the Super Router service allowed more. It now passes whole numbers up to 1,000,000, the Router's own ceiling. A call with no limit still sends 1024 (or `defaultMaxOutputTokens`), so a host that wants long answers sets one.
- **The plugin and router packages pin `@supersolutions/super-protocol` 0.6.0** (`@supersolutions/super-chat-plugin`, `-router`), the version the React Native package already pins, so the lockfile holds one copy. Consumers get the new pin with the next release.
- **The playground experiences are agents** (apps only). Counsel, Milo and SupWallet each run a real `AgentClient` (adapter, runtime, skill, tools, card registry, context builder) on the scripted transport, and what the page shows is what the run produced. SupWallet's proposal is a registered interactive `supwallet-action` card: the run waits for the confirmation, and confirming replaces the card with its receipt. Milo's moments are a `milo-moment` card kind. Counsel has a composer that quotes from the document. Milo and SupWallet use `useComposer`. **Inspect run** reads skill, tools, cards, provider, model, token use and timing from the run's events and metering. The scripted transport estimates usage from the request it was sent, and a script can read the user's message. The provider selector is a fixed "Scripted (no key)" label. SupWallet restores its last thread from `localStorage`.

### Removed

- **The playground's `/api/demo/[experience]` route** (apps only). The experiences run in the page through their own agents and no longer call it.

## 0.7.1

### Added

- **`@supersolutions/super-chat-react-native`**: the native React binding for iOS and Android, with a virtualized thread, a controlled composer and a native card host. It depends on the other Super Chat packages and pins `@supersolutions/super-protocol` 0.6.0, whose `./chat-native` entry defines the native card contract the host follows. No behaviour of the other eight packages changes; they move to 0.7.1 with it.

## 0.7.0

### Added

- **A host can turn its own words in an answer into links** (`@supersolutions/super-chat-ui-core`, `-react-ui`). `MarkdownOptions.autolink` (and `<MarkdownProvider autolink>`) takes `(text) => [{ start, end, href }]`: the matcher sees the text between code, links and maths, unescaped, and each match it returns becomes `<a class="sc-autolink">`. Until now a statute name and article in an answer ("民法第184條") could only be a link if the model wrote one; a host that knows what its words mean can now make every one of them open the thing it names. Matches that are out of range, overlap, are empty or have a destination that is not `http(s)` are ignored, a matcher that throws changes nothing, and a streamed answer renders exactly as it would at the end (the block cache starts over only when the matcher itself changes). Prose with no matcher is as fast as before. New: `AutolinkMatch`. See `docs/guide/ui.md`.

## 0.6.0

### Added

- **Select words in the conversation: "Add to chat" and "Ask in side chat"** (`@supersolutions/super-chat-react-ui`, `-core`, `-client`, `-react`). A bar beside selected words puts them above the composer as a chip that rides with the next message, or opens a second, small conversation (`SideChat`) with them attached. New: `SelectionActions`, `ContextClipProvider` / `useContextClips` / `ClipChips`, `SideChatProvider` / `SideChat` / `useSideChat`; in core `ContextClip` (`excerpt`, `annotations`), `formatClips`, `withClips`, `stripClips`, `clipsOf`; `client.send(input, { clips })`, and `editMessage(id, input, { clips })` keeps the clips of a reworded message. A sent message shows the user's own words with the clips as chips, not as fenced text. Everything is optional and a host with its own composer reads the bus with `useContextClips()`. See `docs/guide/selection.md`. The stylesheet budget goes from 38 to 40 KB (37.1 KB measured, from 36.1).

Found by running axe-core over the playground (every page, light and dark, 360 and 1000 px).

### Fixed

- **A chart (or other wide) card no longer makes the chat wider than the screen** (`@supersolutions/super-chat-react-ui`). A tool result is a grid whose single column sized to its content, so a chart card (about 908 px) kept that width at every viewport and a key-value card with a long value pushed the whole thread sideways by up to 1,900 px on a phone. The column is now `minmax(0, 1fr)` (the chart card is 334 px wide at 390 px), and key and value text wrap anywhere. Tables and code keep scrolling inside their own box.
- **A step limit below 1 ends the turn with a message, not with no answer** (`@supersolutions/super-chat-core`). `maxSteps: 0` (or a negative or `NaN`) made `runAgent` skip the loop: no model call and an empty "Assistant replied". It now fails with an `invalid-request` error that names `maxSteps`.

- **A stream's own error event shows its message, and a gateway's HTML error page no longer fills the chat** (`@supersolutions/super-chat-core`). A provider's `error` event (OpenAI `{ message, code }`, Anthropic `overloaded_error`) reached the reader as `[object Object]` and was never classed as retryable; `toAgentError` now reads a plain `{ message, code | type }`, classes it by the provider's code, and the Anthropic stream passes the type on. A non-JSON error body that is markup (a Cloudflare 502, an nginx 500) is kept in `detail`, and the message is the status line.
- **Plugin cards know the reader's language** (`@supersolutions/super-chat-plugin`). `CardMountContext.locale` was never set, so an Editor card showed `Updated: 2026-12-02T19:30:37.769Z` and Plot formatted numbers without it. The mount now gets `navigator.language`, as the built-in cards already use after hydration (a mount runs in an effect, never on the server).

- **A provider named like an `Object.prototype` member is unknown to the proxy handler** (`@supersolutions/super-chat-server`). An envelope naming `__proto__`, `constructor` or `toString` was looked up on the provider table as if it were a provider and refused later with "Path not allowed"; it now reads as an unknown provider (404), and only the providers the host listed can be named.

- **The proxy handler answers 400 for an envelope `fetch` would refuse** (`@supersolutions/super-chat-server`). A GET or HEAD with a body, a header whose name is not a token or whose value has a line break, is not text or is outside Latin-1, a multipart body with text `fields` or a file without a field name or filename all went to `fetch`, failed there and came back as `502`, metered as an upstream failure. A `query` given as text became `?0=a&1=b`, and an object header or query value was sent as `[object Object]`. Now each is a `400` with the reason, before the provider is called. A `body: null` on a GET is ignored.
- **The Super Router provider reads a gateway's reply as data** (`@supersolutions/super-chat-router`). A success body or stream frame that was valid JSON but not an object (`null`, a string, a list), a reply with no `usage`, a content that was not text, a tool-call list that was not a list, or a tool call with no id or name reached the provider as a `TypeError`. Now the gateway raises `bad_response` and the provider an `AgentError`; token counts that are not non-negative numbers read as 0 instead of `NaN`.
- **A retriever's reply is read as data** (`@supersolutions/super-chat`). A reply that is not a list used to fail the whole retrieval layer in the context trace with a `TypeError`, and one hit with no text did the same. Now it is no evidence for that turn, and a hit without text is left out; the keyword retriever skips documents whose text is not a string.
- **An event stream's `retry:` field is read only as ASCII digits** (`@supersolutions/super-chat`), as the spec has it. It used to accept `-5`, `1e3`, `0x10` and an empty value.
- **A stored card with no spec no longer blanks the whole thread** (`@supersolutions/super-chat-react-ui`). `Thread` split a message's cards by reading `spec.kind` outside the per-card error boundary, so one `card:*` artifact whose `data` was `null`, a list or text (a half-written or hand-edited stored thread) threw `Cannot read properties of undefined (reading 'kind')` and the thread showed nothing. Such a card is left out and the rest of the thread draws. (A card with a spec of the wrong shape was already caught by the boundary and shows its fallback line.)
- **A provider error shows the provider's own sentence for more servers, and `Retry-After` is read by its grammar** (`@supersolutions/super-chat-core`). `errorFromResponse` took the message only from `{ error: { message } }`: a compatible server that answers `{ "error": "Invalid API key" }`, `{ "message": … }` or `{ "detail": … }` (FastAPI) showed the user "p request failed with 401" and a `message` that was an object printed as `[object Object]`. It now takes the first text among those fields. `parseRetryAfter` used `Number()` and `Date.parse()`, which read `0x10` as 16 s, `1e3` as 1000 s, a blank as 0 s, `-5` as "retry now" and a free-form string such as `foo 1` as a date in 2001 (also "retry now"). It now reads delta-seconds (digits, spaces and tabs around) and the one HTTP-date format the header allows; anything else is ignored and the backoff policy decides (the Super Router readers follow the same rule).
- **A card value that is not a number no longer shows as `0`, and a missing cell no longer sorts among the zeros** (`@supersolutions/super-chat-ui-core`, `@supersolutions/super-chat-react-ui`). `formatValue` read every number-like format with `Number(value)`, so an empty string showed as "0" / "$0.00" / "0%", `true` as "1", and a one-element list as its element; an object that was not a number was shown as `[object Object]`. Only numbers (and numbers sent as text) are read as numbers now: an empty or blank cell is "—", a flag or list is shown as itself (JSON). The table card sorted by `Number(cell)` too, so `null` and `""` sorted as 0 between real values; missing and empty cells now come last in both directions.
- **A thread export keeps its tables and code intact, and no longer throws on odd stored data** (`@supersolutions/super-chat-ui-core`, `threadToMarkdown`). A table cell with a `|` or a line break ended the cell or the row (the export of a card whose cell held "a|b" had a different column count from its header), an object cell became `[object Object]`, and a code card whose code held a triple backtick closed its own fence early and spilled the rest of the code into the page. Cells now escape `|` and turn line breaks into `<br>`, objects are shown as JSON, and a fence is one backtick longer than any run inside. A message whose `createdAt` was not a time (`1e21`, text) threw `RangeError: Invalid time value` and lost the whole export; a table with a `null` column or row, an artifact with `null` data and a tool input that cannot be stringified each threw a `TypeError`. They are skipped or shown as `…`.
- **A stored thread with a part that lacks the fields it needs no longer ends a run with a `TypeError`** (`@supersolutions/super-chat-core`). The local and REST thread stores already dropped a message or part that was not an object with a `type`; 24,000 random edits of a stored thread (another tab, an older build, a hand edit) then broke `threadSnapshot` (`p.text.trim is not a function`), `trimHistory` (`text is not iterable`, `reading 'codePointAt'` for a transcript that was a list) and the three provider request builders (`reading 'kind'` for an image with no `source`, `part.mediaType.includes is not a function`). A part is now kept only if it has what its type reads (text for text and reasoning, a readable `source` for image, file and audio, a string `callId` and `name` for a call and its result, `id` and `kind` for an artifact); a `parentId` that is not text becomes `null`. A part type from a newer build is still kept.
- **A non-streaming reply of the wrong shape no longer ends the turn with a `TypeError` or passes junk on** (`@supersolutions/super-chat-core`). `generate`, `startJob`, `pollJob`, `cancelJob`, `uploadFile`, `listModels` (OpenAI, both dialects), `generate` (Anthropic) and `generateImage` took the body of a `200` as the shape the vendor documents. 60,000 mutated replies found: a body of `null`, a list or text that is not JSON (`Cannot read properties of null`, a bare `SyntaxError`), an `output` that was not a list or held `null` (`.some is not a function`, `reading 'type'`), a background job or an uploaded file with no id (the job was started with `id: undefined` and every poll then went to `/responses/undefined`), a response id, model, file name or revised prompt that was a number or object, a `bytes` or `created_at` of `-1` or `1.5`, a model list holding `null` or ids that are not text, an image `created` that was not a number (`createdAt: NaN`). These now give an `AgentError` with a reason (`kind: "unknown"`), and the other fields are read as text and counts or left out. A well-formed reply is unchanged.
- **An MCP server that sends a field of the wrong type no longer ends the turn with a `TypeError`** (`@supersolutions/super-chat-core`). A server is a third party, and 9,000 mutated `initialize`, `tools/list` and `tools/call` replies (JSON and SSE) broke the client in nine places: `"result": null` (`Cannot read properties of null (reading 'tools')`), a `null` in the tool list (`reading 'name'`), a `serverInfo.name` that was not text (`.replace is not a function`), a tool whose description or `inputSchema` was not text or an object (passed on to the model as it came), a call result whose `content` was not a list, held a `null`, a text that was not a string (`text.trim is not a function`) or a resource with no body (`reading 'uri'`). `listTools` now keeps only tools with a non-empty string name and a text description and an object schema (default `{ type: "object" }`), `callTool` returns a failed result ("The MCP server sent no result.") for a reply with no result, and `mapMcpResult` skips what it cannot read. A well-formed server is unchanged.

- **The OpenAI and Anthropic adapters no longer pass on a field of the wrong type** (`@supersolutions/super-chat-core`). Found by feeding both adapters 20,000 mutated streams and 16,000 mutated whole responses. A text, reasoning or JSON delta that was a number, list or object was yielded as it came (`delta: 7`); a tool call with no id or no name was announced as `undefined` (Chat Completions with `""`) and then run; token counts of `-1`, `1.5` or `"7"` went into the usage; a response id of `{}` went into `start` and `finish`; and Chat Completions threw a raw `TypeError` (`Cannot read properties of null`, `number 1.5 is not iterable`) when `tool_calls` held a `null` or was not a list, or when `choices` or `delta` had the wrong shape, as did the non-streaming `partsFromAnthropic`/`partsFromResponses`/`partsFromChat` for a `content`, `output` or `choices` that was not a list. Now only text is text (an empty or non-string delta is dropped), only a non-negative safe integer is a count (otherwise it is left out), a call with no id or name ends the turn with an `invalid_upstream_event` error event (streaming) or an `AgentError` (whole response), and odd shapes are skipped. Real provider output is unchanged: 678 core tests pass.

- **Opening a tool call whose result cannot be printed as JSON no longer takes the whole thread down** (`@supersolutions/super-chat-ui`). A tool that returned nothing (`undefined`), a bigint or a structure that refers to itself threw out of the render when its row was opened (`Cannot read properties of undefined`, `Do not know how to serialize a BigInt`, `Converting circular structure to JSON`), so the chat went blank. The row now shows `undefined`, `10n` or `[Circular]`. Found by opening tool rows with 1 to 10 MB outputs in Chromium; those are fine (about 100 ms, only the first 1,200 characters are drawn).

- **A long conversation no longer redraws its whole history for every streamed token** (`@supersolutions/super-chat-ui`). `Thread` followed the entire run, so each token re-rendered every finished message. In Chromium, streaming 300 tokens into a thread of 2,000 messages took 21.6 s (frames up to 656 ms); it takes 7.0 s now, and 500 messages went from 3.8 s to 2.1 s. `MessageView` is memoised and `Thread` reads only the run's status and part count. What remains is the browser laying out 49,000 nodes; a host with very long threads can add `content-visibility: auto` to `.sc-thread > div` (3 s at 2,000 messages) at the cost of estimated scroll heights.

- **The "Thought for Ns" button is named by the words on screen, and its label is readable** (`@supersolutions/super-chat-ui`). Its accessible name was only "Toggle thought", so a voice-control user saying what they see ("Thought for 5s") could not click it (WCAG 2.5.3); the name now starts with the visible words and then says what the button does. The "for Ns" text was drawn at 3.4:1 against the page and is now 5:1.

- **The playground passes axe on every page except one heading** (apps only). Switched-off rows on Skills and Tools were faded with `opacity` (contrast 2 to 3:1), now muted ink; the Companion and Legal experiences nested a `<main>` inside the shell's; scroll areas (Legal document, the Requests table, guide tables) can be reached by keyboard; the search button, Legal clause buttons and the Legal "Matter" caption have names that contain their visible text and readable contrast.

- **The keyword retriever costs a query's distinct words, not its length times the candidate chunks** (`@supersolutions/super-chat-core`). A pasted 340 KB message against 5,000 chunks took about 3 s on the main thread; it takes about 20 ms now, with the same scores and order.

- **Skill matching reads the user's message once, not once per skill** (`@supersolutions/super-chat-core`). `matchSkills` tokenized the whole query again for every skill, so a pasted 1 MB message with 200 skills took about 4 s on the main thread before the request left; it takes about 30 ms now, with the same ranking. `scoreSkill` takes an optional prepared query for this.

- **History compaction no longer returns a history over the limit when the summary is long** (`@supersolutions/super-chat-core`). A summarizer that ignored "brief" and wrote more than the limit left only the summary (the recent turns were trimmed to nothing) and the next request was still too large. Now a summary that alone fills the limit is dropped and the history is trimmed instead.

- **The Super Router gateway raises `GatewayError('bad_response')` for a success reply that is not JSON, or a stream frame whose data is not JSON** (`@supersolutions/super-chat-router`). It used to leak a bare `SyntaxError` (an `unknown` agent error with a parser message). An error body whose `code` or `request_id` is not a string no longer becomes the error's code.

- **The playground's demo API answers 404 for an experience, and falls back to OpenAI for a provider, named `constructor` or `toString`** (apps only). They were checked with `in`, which also finds `Object.prototype` members, and the provider case ended in a 500.

- **The playground and the site build with Next.js 15.5.29 and patched PostCSS, nanoid, source-map-js and sharp** (apps only; no published package changes). `pnpm audit --prod` listed 18 advisories, 3 of them critical remote-code-execution ones in Next.js 15.5.22. Now it lists none.

- **A card kind, code language, checklist status or surface component named like an `Object.prototype` member (`constructor`, `__proto__`, `hasOwnProperty`) is unknown, not a crash** (`@supersolutions/super-chat-ui`, `@supersolutions/super-chat-ui-core`, `@supersolutions/super-chat-core`). These names come from the model and were looked up in plain tables, so a card of kind `constructor` rendered `Object` as a component and threw. They are now looked up by own key.

- **The thread picker keeps the newest list, and a store that fails to list does not raise an unhandled rejection** (`@supersolutions/super-chat-react`). `useThreadList` set whatever `list()` answered last, so a slow list fetched before a delete or a new thread could come back after it and put the old list on screen; only the newest request's answer is kept now. A thread store whose `list()` rejected (a REST store that is down, with no `onError`) made the status-change refresh an unhandled promise rejection; the picker now stays as it was.

- **A built-in card with a field of the wrong type is refused, so the model can fix it, instead of failing in the renderer** (`@supersolutions/super-chat-core`, `-react-ui`). The validators checked the fields they named and let the rest through, so `items: [null]`, `rows: [null]`, a `detail` that was an object, `bands: 1e308` or an `added` list that was not a list passed as a valid card, the model was told it worked, and the renderer threw: the reader saw "couldn't load". 250 of 1,000 generated cards did. Built-in cards are now also held to the types their schema declares (an optional field may be absent or null; enums, lengths and which fields are required are as before; long lists are checked by their first 500 entries) and the model gets `keyvalue.items[0] must be an object (got null)`. An edit review whose hunk has only `added` or only `removed` lines is drawn instead of failing. A seeded test renders what the validators accept for every kind.

- **A cancelled request stops retrying at once** (`@supersolutions/super-chat-core`). `withRetry` waited out the whole backoff (up to the policy's maximum, or a `Retry-After`) and ran the request again when the signal was already aborted, because an abort that has happened does not fire again; a stream cut by the abort itself looks like a retryable network error, so Stop could sit for seconds and send two more requests. It now rejects with `cancelled` straight away. `parseRetryAfter` no longer returns a negative wait for `Retry-After: -5`.

- **A provider profile's root URL is cleaned the way it says** (`@supersolutions/super-chat-core`). `normalizeProviderProfile` refuses a query or fragment, but a bare `?` or `#` slipped through and stayed in `baseUrl` (`https://a.example/v1/?` became a root every endpoint path was appended after the `?`), and a root ending in two slashes kept one. It is now built from the origin and path. A profile that is not an object, or whose `id`, `label` or `baseUrl` is not a string, is refused with a message instead of a `TypeError` from inside the function.

- **A document the browser would not store is no longer lost without a word** (`@supersolutions/super-chat-core`). When `localStorage` was full or off (private mode, no storage), `createLocalDocumentStore` threw the write away silently: `create_document` told the model it had saved, and the next `get` found nothing. It now writes without the undo history first (the heavy part), and if that does not fit either, keeps the documents in memory for the life of the page, so the model, the editor and undo still agree. A reload cannot bring back what the browser refused.

- **A long run of one character no longer freezes the Markdown renderer** (`@supersolutions/super-chat-ui-core`). Three rules backtracked without end: a heading with a long run of whitespace inside it (`# a` followed by 20,000 spaces ran for minutes; a model or a pasted message can produce it), a URL followed by thousands of sentence marks (`http://a....x`, quadratic), and the trailing-whitespace trim of a list item, which made a list nested 800 levels deep take two seconds. Headings and URL tails are now single linear passes, and a test keeps the heading rule identical to the regex it replaced over about 300,000 short strings. A heading line that contains `\r`, `\u2028` or `\u2029` and is longer than 2,000 characters is no longer read as a heading.

- **The local document store reads only what is a document, and finds only its own ids** (`@supersolutions/super-chat-core`). `createLocalDocumentStore` took whatever `docs` and `past` held: a value of another shape (`docs: 5`, an array, entries that were not documents) came back as a document or threw in `list`, and a model-chosen id such as `constructor` or `toString` found the object's own member (`get("constructor")` returned a function), while `__proto__` could not be stored at all. Entries that are not documents are now dropped on read, and the records have no prototype.

- **An event stream that never ends an event no longer fills memory** (`@supersolutions/super-chat-core`). `parseSSE` kept every line of an event until a blank line arrived, so a runaway or hostile upstream that never sent one was buffered without limit (the Super Router parsers, Go and Python already stop at 2 MB). It now stops with a non-retryable `invalid-request` `AgentError` once one event, its unfinished line included, passes 32 million characters, far above a real event (a base64 image in one `data:` field is a few MB). `parseSSE(stream, { maxEventChars })` sets another limit; heartbeats and events that were already dispatched do not count.

- **A plugin that declares its tools or cards badly is refused with a reason, not a TypeError** (`@supersolutions/super-chat-plugin`). `installChatPlugin` threw `Cannot read properties of null` for a `tools` list holding a `null` (the validator in super-protocol 0.4.1 threw it), and for a `tools` or `cardKinds` that is not an array. Now a non-array list or a card kind without a name is a `PluginInstallError`, and a tool entry that is not an object is listed in `refusedTools` (`invalid-name`) while the rest installs. Two more refusals: a tool whose `description` is not text (`invalid-description`; the model provider refused the whole request on every step) and one without a `run` function (`invalid-run`; it was offered to the model and failed on every call). `MountController` reports a mount that returns no handle, or a Promise, once when it attaches and stays detached; it used to fail on every update and again on destroy, and `attached` was `true` for a `null` handle.

- **A model stream that closes early is an error, not a finished answer** (`@supersolutions/super-chat-core`, `-integration-router`). A serverless or proxy timeout, or a dropped connection, used to end the turn as if the model had stopped: Anthropic and Responses streams gave `finish: unknown`, a Chat Completions stream gave `stop`, and the Super Router provider gave `unknown`, each with the half-written text kept and no error. Now a stream with no `message_stop`, no `response.completed`/`failed`/`incomplete`, no `finish_reason` and no `[DONE]`, or no `request.completed`/`failed`, throws a retryable `network` `AgentError` ("The model's stream ended before it finished."). What had streamed stays in the transcript and the step is metered as failed with its partial usage. A Chat Completions server that sends `[DONE]` without a `finish_reason` still ends with `stop`. The Super Router provider also skips events that are not objects, rejects a completed tool call with no id or name (it threw a `TypeError`), and sends `max_output_tokens` as a whole number (NaN or a fraction was refused by the router).

- **Code blocks and tables that scroll sideways can be scrolled by keyboard.** `CodeBlock`'s body, the `table` card's wrapper and fenced code in rendered Markdown (`<pre>`) now take focus (`tabindex="0"`, with a focus ring), so a long line or a wide table is reachable without a mouse (axe `scrollable-region-focusable`). Tables from Markdown already did; this makes code and table cards the same. It adds one tab stop per block.

- **The proxy handler checks the envelope's `method`** (`@supersolutions/super-chat-server`). It is upper-cased (`fetch` only does that for six methods, so a lower-case `patch` went upstream as written and missed a `PATCH /path` allowlist entry written the other way) and must be a plain token: `GET /x` or `CONNECT` used to fail inside `fetch` and come back as a 502 that `onRequest` counted as an upstream failure; they are now a 400 and nothing is forwarded or metered.

- **A stream frame that is not a whole event no longer ends the turn with a `TypeError`** (`@supersolutions/super-chat-core`). A compatible server can send `data: null`, a message_start without its message, a message_delta without its delta, an `error` event without an error object, or a completed Responses object without `output`; the Anthropic, Chat Completions and Responses readers read each as far as it goes (a frame that is not an object is skipped) instead of surfacing "Cannot read properties of undefined" to the person. About one in eight random mutations of the three stream shapes used to do that.

- **A turn whose runner ends without finishing no longer leaves the thread "running" for good** (`@supersolutions/super-chat-client`). A runner that followed a server and threw after some text (a dropped connection) committed the partial message but left `status` at `running`, so the thread could not take the next message; one whose stream closed cleanly without `run-finish` did the same. Both now end as `error` (the second with "The run ended before it finished."), and the partial text is kept. A person's stop is a finished turn even when a fetch-backed runner reports the abort as an `AbortError` throw (it used to show as an error). `stopping` is cleared when a stopped turn produced nothing and when `newThread()` or `openThread()` moves away from a running turn. A frame that is not an event (`null`, a string) is skipped instead of ending the turn with a `TypeError`.

- **A tool that returns a value JSON cannot hold no longer ends the run** (`@supersolutions/super-chat-core`). An output with a cycle, a BigInt, a getter that throws or a function used to reach the next model request, fail there with "Converting circular structure to JSON" and end the turn; the `tool-result` event it left behind also could not be serialised, which breaks a server that streams events. It is now an `execution-error` result that says so ("Tool "x" returned a value that cannot be sent as JSON (…)"), so the model can react and the stream stays valid.

- **The `remember` tool and the memory layer hold up to careless or hostile facts** (`@supersolutions/super-chat-core`). A fact keyed `__proto__` was reported as remembered by the localStorage store and never saved. The tool accepted a non-string `value` (it was shown to the model as `[object Object]`) and any length, and the memory layer is one layer that the context builder drops whole when it does not fit, so a single 2 MB fact switched every remembered fact off. The tool now refuses a non-string value, a key over 100 characters and a value over 2,000 with a message the model can act on; the layer clips a longer stored value and joins a fact that has line breaks onto one line, so it cannot forge further entries.

- **A stored thread with a broken message no longer fails to open** (`@supersolutions/super-chat-core`, `-client`). The stores promise that "a corrupted entry reads as absent", but a record that parsed as JSON was trusted: a `null` message, a message without `parts` or a `null` part made `openThread` throw ("Cannot read properties of null"), and a record with no `meta.id` opened as a thread with no id. Reading now keeps the messages and parts that have the shape the client reads and drops the rest, and a `headId` that is not in the thread falls back to the last message (an explicit `null` is kept). Applies to the localStorage, REST and in-memory stores and to v1 records.

- **The localStorage job and file stores read a record of another shape as absent** (`@supersolutions/super-chat-core`). A job entry that was valid JSON but had no handle (`{}`, a number) reached `reap` and threw at app start; a file store holding entries that were not files, or a file with the id `__proto__`, lost or broke them. Entries are now checked for the fields the runtime reads, and the file store keys by a prototype-less record.

### Tests

- `packages/core/src/providers/stream-malformed.test.ts`.
- `backends/typescript/server/src/method.test.ts`.
- `ui-core` Markdown tests expect `<pre ... tabindex="0">`; `CodeBlock.test.tsx` holds the body's tab stop.

Eleven relative links in the package READMEs (to the root README, `docs/` and sibling packages) pointed at paths from before the `packages/` move and are corrected.

The playground was also brought to zero axe findings except two dimmed states: unselected rows on the Skills and Tools pages are drawn at half strength on purpose, which axe reads as low contrast.

## 0.5.0

Requires `@supersolutions/super-protocol` 0.4.1 (unchanged; the plugin and router packages pin it). No change to super-protocol: every shared shape stays as it was. Everything below is additive unless it is under Changed.

### Added

- **Accessibility.** The thread is `role="log"` with `aria-busy` while a turn streams, and a polite live region announces that an answer started and finished (not each token). Icon-only controls have names, and `forced-colors: active` (Windows high contrast) keeps borders, focus rings and the selected, pointed and rated states visible without colour.
- **Selection survives streaming.** The live answer is patched block by block instead of replaced, so text selected in an answer that is still arriving stays selected (a Playwright test holds this). One loss remains: the selection is lost once, at the moment the turn commits.
- **Markdown renders what models write** (`@supersolutions/super-chat-ui-core`): task lists, bare links, safe images (a link unless the host opts in), and `$…$` / `$$…$$` maths. Fenced code is coloured by a small built-in highlighter (JS/TS, Python, JSON, shell, SQL, HTML/CSS, YAML, diff). Slots, through `MarkdownProvider` or `MarkdownOptions`: `highlight` (replace the highlighter, or `false`), `math` (a typesetter; off by default so a price is never maths) and `images` (`"link"` by default, which fetches nothing; `"embed"` loads them). `highlightCode`, `HIGHLIGHT_LANGUAGES`, `tableToTsv` and `tableToMarkdown` are exported. No new dependency.
- **Code block and table actions.** Copy on a fenced block; copy as TSV and as Markdown on a table, in rendered Markdown and on the `table` card.
- **`Suggestions` and `EmptyThread`**, and `Thread` props `suggestions` and `empty`. Nothing is invented: the host supplies every prompt.
- **`Composer` `accept` and `maxFileBytes`.** A refused file is listed under the composer (`role="alert"`) with the reason, never dropped silently.
- **`LabelsProvider`, `useLabels`, `enLabels`, `zhTW`, `formatBytes`.** Every word the kit writes comes from one typed table, with a zh-TW preset (a first translation) and nested partial overrides. Subpath `/labels`.
- **`Thinking` splits CJK sentences** with `Intl.Segmenter` (a CJK-aware fallback where it is missing).
- **Inline citations.** `[[1]](ref:<card id>?cite=<item id or number>)` points into a citations card through the existing card-ref mechanism. `CitationsCard` gains an optional `id`, and each item an optional `id` (validated; duplicates refused). New: `builtinCardRefHost`, `chainCardRefHosts`, `useCardRefTarget`. `Thread` installs `builtinCardRefHost` when no host is above it; to keep another host as well, chain them.
- **Per-answer controls.** `Thread` / `MessageView` props `onFeedback` (thumbs, `aria-pressed`; not drawn without a handler), `actions` (extra controls beside copy and regenerate) and `formatError`.
- **`ToolDefinition.display`** (`label(input)`, `summary(output)`): how a call reads on its row. A throw falls back to the tool name; text is clamped to 140 characters. A finished call also shows a duration bar.
- **Reading tokens:** `--sc-measure` (72ch), `--sc-density` with `[data-sc-density="compact"]`, `--sc-fade-in` (0ms: off; the fade is CSS-only and never runs under reduced motion), and a heading ramp (`--sc-fs-h2`, `--sc-fs-h3`).
- **Subpath exports** of `@supersolutions/super-chat-ui`: `/cards`, `/agent`, `/surfaces`, `/labels`.
- **`pnpm check:size`** (`scripts/check-size.mjs`, part of `pnpm verify` after the build): bundles single imports the way an app would and fails past a budget. The budgets are proposals, not decisions.
- A guide page, [Make the transcript yours](docs/guide/ui.md).

### Changed

- **Tree-shaking works again.** `import { CodeBlock }` was 40.1 KB gzip and is 3.0 KB; `{ Thread, Composer }` went from 51.5 KB to 35.7 KB. The cause was a spread of a call in `BUILTIN_RENDERERS` that ran at load and kept every card view; `BUILTIN_RENDERERS` is now a plain object and the default registry is built on first use (`getDefaultRegistry()`). Pure annotations were added where a `createContext` or a table was built at load. The Markdown renderer grew from 5.2 KB to 8.1 KB (the highlighter, task lists, maths and image handling), and `styles.css` from 32.7 KB to 36.1 KB.
- `Thread` shows a default empty state (title, one line, any suggestions) before the first message. Pass `empty={null}` for none.
- `thoughtFor(seconds)` in the labels receives the number only; the label owns the unit.
- Heading levels in rendered Markdown are unchanged (`#` is still `h2`); sizes now follow a ramp.
- `Copy` on an answer copies its Markdown source, not its rendered text.

### Fixed

- **The file picker attached nothing.** The input's live `FileList` was emptied (`value = ""`) before it was read. It is copied first, and a file the reader cannot read is reported rather than lost.
- Editing a sent message dropped its non-text parts (attachments). They are kept, and the editor takes focus, closes on Escape and sends on Ctrl or Cmd+Enter.

## 0.4.4

Requires `@supersolutions/super-protocol` 0.4.1 (the plugin and router packages pin it).

### Added

- `runAgent` and `repairToolArguments` are now tested against the shared agent-loop conformance data of [Super Protocol](https://github.com/Super-Solution/super-protocol) (`agent-loop.v0.json`, `tool-repair.v0.json`), the same files the TypeScript reference machine and the Rust crate there are tested against, so a second implementation of the loop can be held to what this one does. Copies live in `packages/core/src/conformance/` (see its README); the tests that read them are `runtime/agent-loop.conformance.test.ts` and `tools/repair.conformance.test.ts`. Tests only: nothing in the published packages changes for this.

### Changed

- A person declining an approval only tells the model; the run goes on. This is what the code always did for a runtime approval (`side: "confirm"`), now stated and made consistent: `userDeclined` never fired for it (it looked for `output.cancelled`, which only a tool that asks for itself receives), so `DEFAULT_STOP_CONDITIONS` quietly did not include a stop on decline. `userDeclined` now fires on every shape of a person's no (a declined runtime approval, `{ cancelled: true }` from a tool that asks for itself, a declined `visualize` card), is documented as opt-in, and is no longer in `DEFAULT_STOP_CONDITIONS`, which is now `[consecutiveFailures(3)]`. A host that wants a "no" to end the turn adds `userDeclined` to `stopWhen`. `isUserDecline` and `USER_DECLINED` are exported. No change to what a run does by default: the defaults were never applied by `runAgent` itself, and no package in this repository passes them.
- A plot card refused for a missing `spec` now shows a real nested example in `expected` (a small valid plot spec inside `spec`, with `alt` beside it) instead of `spec: { ...a plot spec }`. A model that sent the plot's fields flat inside the card spec gave up on the plot after one refusal; this comes with super-protocol 0.4.1. Error text only.

## 0.4.3

### Changed

- `visualize` refusals now carry the card kind's own `summary` as `expected` when the kind's validator gave no shape of its own. A refusal such as "symbol must be an object." named the wrong field but not the right one, so a model guessed again on the next step; it now sees how the card is built (its `summary`) at the point of failure. A kind that already returns `expected` keeps it, and a kind with an empty summary adds nothing. Additive and only on refusals.

## 0.4.2

### Added

- A failed tool call that left out a required argument now says so. Models sometimes send a call with no arguments for a tool whose `inputSchema` lists required ones; the tool's own error is short and specific to the tool ("No symbol given."), and a model that does not see why often sends the same call again. When a call failed (the output has an `error`, or the tool reported a failure) and a top-level `required` key is absent or null in its input, the output gains `missing` (the names) and `expected` (each one's `type`, `enum`, bounds and `description` from the tool's own schema) beside the tool's error. Additive and only on failures: a call that succeeded is never checked, so a tool may still default a required key, and an output that already carries `missing` or `expected` is left as it is. `explainMissingInput` is exported from `runtime/execute-tools`.

## 0.4.1

### Fixed

- A card shown in the side panel opens there again when the thread is reloaded. The committed message now keeps `placement: "panel"` on the card's `artifact` part (`ContentPart` gains an optional `placement`), and `MessageView` restores it, so a saved turn no longer draws its panel card in the chat. Turns saved by 0.4.0 have no placement and stay inline.

## 0.4.0

Requires `@supersolutions/super-protocol` 0.4.0 (the plugin and router packages pin it).

### Added

- A turn can run on your server while the same client and UI follow it. `AgentClientConfig.runner` (`TurnRunner`) replaces the in-process loop with a function that starts the turn elsewhere and yields its `RunEvent`s; `serverRunConfig({ runner })` builds a config with no provider, tools or context builder in this process. The runner is told what started the turn (`TurnContext.kind`) and whether the person asked for a stop (`stopRequested`), so opening another thread leaves a server-run turn running where pressing stop cancels it. `client.resume()` follows a turn that is already running, for a reload or a turn the server started. See [Run the agent on your server](docs/guide/server-run.md).
- Cards can open beside the chat. `createBuiltinTools({ placements: ["inline", "panel"] })` (or `createVisualizeTool`) lets the agent send `placement: "panel"` with a card; any tool can return `placement: "panel"` next to its `card`. Interactive cards always stay in the chat, a placement the host did not enable is refused, and panel cards are not previewed while they stream. The placement is kept on `Card.placement` and in `$card`, so history restores it. super-chat-ui adds `ChatPanelProvider`, `ChatPanel`, `useChatPanel` and `PanelCardLine`: inside a provider a panel card leaves a line in the thread that reopens it, and `ChatPanel` draws it wherever the host lays it out. Without a provider nothing changes. Renderers get a `placement` prop, plugin mounts get `placement` in `CardMountContext`, and `installChatPlugin` reports a plugin's `panel` card kinds as `panelKinds`. See [Cards beside the chat](docs/guide/panel.md). Requires `@supersolutions/super-protocol` 0.4.0.
- `run-snapshot`, a `RunEvent` that replaces what a consumer holds for a run with the parts and cards so far. For joining a run part-way, or recovering a stream that dropped when the missed events cannot be replayed. `runAgent` never emits it.

### Fixed

- A turn left behind by a thread switch no longer clears the next turn's abort controller when it unwinds late, which could leave `stop()` unable to stop the new turn.

## 0.3.0

Requires `@supersolutions/super-protocol` 0.3.0 (the plugin and router packages pin it).

### Changed

- Approval cards speak to the person approving. Before a tool that asks first runs, the card says what will happen in a sentence, lists any details worth checking, and ends with one question above buttons named for the action. It no longer shows tool names, package names or raw JSON. A tool can word its own card with the new optional `approval(input)` on `ToolDefinition`, and plugin tools can pass the same; without it the card uses the description's first sentence, the input's plain fields, "Allow this?", and Allow / Not now. `approvalCard()` builds it. A confirm card may now have no detail rows when its `description` already says everything.
- A card that can't be drawn shows its own `alt` text, or a line naming it by its title, instead of its error, its kind or its JSON. The details go to the console. This covers plugin cards that fail to mount (`PluginCardFallback`, `onCardError` on `pluginRenderers`), renderers that throw, and kinds with no registered renderer. The expired-card line no longer names the kind.

### Added

- Words in an answer can point at a card. A `[text](ref:<card id>?…)` link renders as a phrase that, inside a `CardRefProvider`, highlights what it means when hovered or focused, and reveals it when chosen (click, Enter, Space or tap). Escape dismisses it. Without a provider it stays plain text, and a reference nothing can answer turns into text with the reason as its tooltip. `pluginCardRefHost` routes references to mounted plugin cards through their `ref()` handler, so any card kind that implements it works, not only Chart. `ProseHtml` makes the spans live wherever rendered Markdown is shown; `parseCardRef` reads the link. The format is defined in super-protocol (`docs/CARD-REFS.md`).

## 0.2.3

### Fixed

- A turn no longer jumps when it is saved. The streaming caret sits at the end of the last line instead of on a line of its own, and the meta row's place is held while the turn is written.
- A surface streamed into the thread stays one element from its first part to its finished card, so it is not drawn twice.
- Charts stay legible in narrow containers. A narrow layout with fewer ticks replaces the scaled-down wide one below 600px, and one axis uses one unit, such as 50K and 150K instead of 50,000 and 150K.
- A table header no longer wraps or clips its label. The agent composer's send button no longer clips its arrow.

### Changed

- The edit control sits beside the user's message instead of inside it. It shows on hover or focus with a mouse, and stays visible on touch.
- A labelled orb (`pill`) shows the orb and its words without a capsule around them.

## 0.2.2

### Fixed

- A streaming surface no longer jumps or redraws. The part the model is still writing holds its place with a placeholder sized for its kind, parts that have not arrived get a single line, and each part fades in where its placeholder stood. A surface card keeps one view from its first streamed part to the finished interface, so charts and tables are not drawn twice.
- A card's Copy and Download no longer leave an empty row under a well inside a surface. With a mouse they float over the card's top corner.

### Added

- `previewSurface` reports the part still being written as `pending`, and `AgentSurface` takes a `streaming` spec to show it before the client knows the surface.

## 0.2.1

### Removed

- The "Your turn" chip on unanswered cards. The waiting border still marks them until they are answered.

### Fixed

- `installChatPlugin` installs a plugin again when one of its tools has an invalid `authority` or `confirm`. Since 0.2.0 the whole plugin was rejected; now only that tool is refused and listed in `refusedTools`, as before.

## 0.2.0

### Added

- New optional tokens: `--sc-accent-strong`, `--sc-accent-tint` and `--sc-radius-lg` (derived from `--sc-accent` and `--sc-radius` unless set), plus `--sc-line-strong`, `--sc-radius-pill`, `--sc-scrim` and the `--sc-turn`, `--sc-turn-strong`, `--sc-turn-tint`, `--sc-turn-line` and `--sc-on-turn` waiting colours.
- **Surfaces**: agents can assemble an interactive interface from layout, display and input components plus any registered card kind, with a local data model, declarative bindings and a closed set of actions. See [`docs/guide/surfaces.md`](docs/guide/surfaces.md).
- Text and interface parts now render in the order they happened, in live and finished turns. Threads saved earlier keep their original layout.
- `AgentClientConfig.cards` and `CardRendererProvider`'s `registry` prop: interactive behaviour now comes from the card registry, so `editreview` and plugin kinds are treated as interactive.

### Changed

- **The kit's default look now follows the Super Chat design system.** Hosts that set no tokens of their own will see a different interface: violet accent in place of blue, neutral light and dark palettes, new chart series colours, a person's message as an ink slab, 16px composer and overlay corners, and JetBrains Mono first in the mono stack. Every `--sc-*` token still works. Hosts that set `--sc-accent` or `--sc-radius` keep their theme, and focus rings, links and selection follow that accent.
- An unanswered choice, form, confirm or edit review now shows a "Your turn" chip and a waiting border until it is answered.
- Controls share one focus ring and reach 44px touch targets on coarse pointers. Movement stops under `prefers-reduced-motion`.
- **`side: "confirm"` is now enforced by the runtime.** A tool with that flag shows an approval card before it starts, and does not run if the person declines or the host cannot ask. A tool that already asks through `ctx.requestCard` should set `confirmation: "tool"`, or the person is asked twice.

### Fixed

- Bars on a category axis are centred in their band instead of being cut off at the plot edges.
- A card updated in place keeps the output slot of the call that first drew it.

## 0.1.0

First release of the reset `@supersolutions/super-chat-{core,react,ui}` line (the packages move from the `@super-solution` npm scope to `@supersolutions`).

The repository history and version numbers were reset on 2026-11-07. Earlier
`0.x` versions published under `@super-solution/super-chat-*` or the former
`@zzyzxlabs/super-chat-*` names remain Apache-2.0 licensed for everyone who
received them, but are superseded by this line and receive no further updates.

The code is the same Apache-2.0 framework; the copyright holder is now
SUPER SOLUTION LABS INC. See [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE).
