# Context assembly

Most chat apps *accumulate* an array of messages and hope it fits. superchat
**derives** the context every turn from named sources under an explicit token
budget, and records why each layer was included, truncated or dropped.

The failure this prevents is specific and common: history grows, silently starves
the system prompt, and the model "forgets" its rules. It reads like a prompt
problem. It isn't.

> **Live panel:** `/skills` shows the context a query assembles, layer by layer.

## Build one

```ts
import { ContextBuilder } from "@supersolutions/super-harness-core";

const contextBuilder = new ContextBuilder({
  identity: "You are a support agent for Acme. Today is 20 August 2026.",
  skills,                    // a SkillRegistry
  contextWindow: 128_000,
  maxOutputTokens: 4_000,
  keepRecent: 8,             // verbatim turns kept at the tail when summarizing
  sources: [/* … */],
});
```

`identity` is **always pinned**. That is deliberate: identity is not negotiable
under budget pressure, so it is never the layer that gets dropped to make room.

## Read the trace

```ts
const context = await contextBuilder.build({ messages });

context.system            // the assembled system prompt
context.messages          // history after compaction/trimming
context.toolNames         // tools allowed this turn, after skill unlocks
context.trace.entries     // [{ id, kind, status, tokens, detail, ms }, …]
context.trace.totals      // { system, history, tools, total }
context.trace.headroom    // tokens left for the reply — negative means over-packed
context.trace.warnings
```

Each entry carries a `status` of `included`, `truncated`, `dropped`, `compacted`
or `failed`, plus `originalTokens` when something was cut down. "Why did the agent
know that" becomes a thing you read rather than a thing you guess.

In React you don't have to build this yourself — the runtime emits it:

```tsx
import { ContextInspector } from "@supersolutions/super-chat-ui";
<ContextInspector />        // renders the trace from the current run
```

Or headlessly, from the event stream:

```ts
for await (const event of runAgent(messages, config)) {
  if (event.type === "context-built") {
    console.table(event.trace.entries);
    if (event.trace.headroom < 0) console.warn("over-packed", event.trace.warnings);
  }
}
```

## Load only what a turn needs

The system prompt and the tool definitions are sent on every step of a run. When some rules only matter for some
questions, give those skills `mode: "routed"` and tell the registry how to pick them:

```ts
const skills = new SkillRegistry(
  [
    { id: "core", name: "Core", description: "Always on.", mode: "always", body: coreRules },
    { id: "research", name: "Research", description: "Looking things up.", mode: "routed", body: researchRules, tools: ["search"] },
    { id: "drafting", name: "Drafting", description: "Writing documents.", mode: "routed", body: draftingRules, tools: ["save_draft"] },
  ],
  {
    // Plain code over the question: no model call, the same answer every time.
    route: ({ query }) => (/^(shorter|as a table)/i.test(query) ? [] : undefined),
    onRouteError: (error) => console.error(error),
  },
);
```

- The route returns the ids of the routed skills this turn needs. `[]` is none of them.
- Return nothing when unsure and **all of them load**. With no `route`, a routed skill behaves as an `always` one, and
  the assembled prompt is the same text. Test that for your own packs before you move rules out of one long prompt.
- A route that throws, or names an id that is not a routed skill, also loads everything and reports to `onRouteError`.
- A loaded routed skill is pinned like an `always` one. Routed skills are not listed in the `loadSkill` index.
- A skill's `tools` are unlocked only when it loads. That withholds a tool only if the tool is in no preset.
- `ctx.messages` is there when the last message is not enough (a follow-up, an attachment). `forceSkillIds` still adds
  a skill the route left out.
- This saves tokens. It is not a permission check, and a different route from one turn to the next gives up some
  prompt caching.

## Sources

A source is a named contributor. Sources run **in parallel**, so one slow
retrieval doesn't serialize behind another.

```ts
export type ContextSource = {
  id: string;
  run(input: ContextSourceInput): Promise<ContextSourceResult> | ContextSourceResult;
};
```

`input` carries `messages`, `query` (the latest user text — what memory and
retrieval match against), `vars`, and a `signal`. The result contributes `layers`,
and may also unlock `tools` — which is how a matched skill enables its own tools.

Three come built in:

```ts
import {
  createMemorySource, createLocalMemoryStore,
  createRetrievalSource, createKeywordRetriever,
} from "@supersolutions/super-harness-core";

const memoryStore = createLocalMemoryStore("myapp:memory");

sources: [
  // Cross-thread memory, read half. The `remember` tool is the write half.
  createMemorySource(memoryStore),
  // Retrieval: cited evidence. createKeywordRetriever is a lexical reference
  // impl — swap in your own vector store behind the same Retriever interface.
  createRetrievalSource(createKeywordRetriever(DOCS), { limit: 3 }),
  // App state: lets the agent read the host UI it is embedded in.
  createAppStateSource(myAppState),
]
```

### Memory the person can see and change

The `remember` tool writes facts as the model learns them; the person should be able to read
them, correct them and take them back. Three pieces, all optional:

```tsx
import { Thread, MemoryPanel } from "@supersolutions/super-chat-ui";

const [memory, setMemory] = useState<{ focus?: string } | null>(null);

// A turn that called `remember` shows "Remembered" or "Forgot" beside its answer.
// With onOpenMemory the note is a button that opens your memory screen at that fact.
<Thread onOpenMemory={(key) => setMemory({ focus: key })} />

// The screen: newest first, edit in place, delete one, clear all, undo either kind
// of delete. Put it in a drawer, a sheet or a settings page.
{memory ? <MemoryPanel store={memoryStore} vars={{ userId }} focusKey={memory.focus} onClose={() => setMemory(null)} /> : null}
```

To draw it yourself, `useMemoryManager(store, { vars })` gives the same state and actions
(`entries`, `status`, `failure`, `removed`, `update`, `remove`, `clear`, `undo`, `refresh`)
with no markup, and `createMemoryManager` in `@supersolutions/super-chat-ui-core` is the same
thing without React. Pass the same `vars` the agent runs with, so the screen lists the facts
the model reads.

The screen follows the model's writes as they happen when the store can say it changed.
`MemoryStore` has two optional methods for that; both built-in stores have them, and a store
you wrote yourself keeps working without them:

| Method | What it is for | Without it |
| --- | --- | --- |
| `subscribe(listener)` | The screen lists again when anything writes, the model or another tab (`createLocalMemoryStore` listens to the `storage` event). Returns the unsubscribe. | The screen lists again after its own edits and each time it is opened. |
| `restore(entries)` | Undo puts deleted facts back with their own `updatedAt`, so they return to their place in the list. | Undo writes them back with `set`, oldest first: same order, today's time. |

### Temporary chat

A temporary chat is a conversation memory stays out of: nothing remembered is read into it, nothing
said in it is remembered, and it is not saved to the history. It is a mode of the thread:

```tsx
const client = new AgentClient({ ...config, temporaryChat: { persist: false } });   // the default
client.setTemporary(true);           // also `temporary: true` in the config, or newThread({ temporary: true })

<Composer temporaryChat />           // a "Temporary chat" switch in the composer bar
<Thread />                           // shows a line saying what the mode means while it is on
```

- **One flag, read everywhere.** While the thread is temporary, every turn's `vars` carry
  `TEMPORARY_CHAT_VAR` (`"superchat.temporary": true`, test it with `isTemporaryChat(vars)`). The
  memory source injects nothing, `remember` refuses (`failure: "denied"`, nothing written or
  forgotten), `recallMemory` returns nothing. A source or tool of your own can check the same flag;
  a runner on a server receives it in `config.vars` and as `turn.temporary`.
- **The memory tools are hidden** from the model as well: `temporaryChat.hideTools` (default
  `["remember", "recallMemory"]`) is added to the turn's `toolResolution.deny`. The tools refuse on
  their own too, so a renamed one still writes nothing.
- **Not saved** to the `threadStore`, unless `temporaryChat.persist` is true: then it is saved with
  `meta.temporary: true`, so a history list can leave it out or label it, and opening it comes back
  temporary.
- **Switching mid-thread starts a new thread.** `setTemporary` changes an empty thread in place; a
  thread with messages is left as it is and a new one starts in the new mode, as a chat cannot be
  half remembered. `newThread()` keeps the current mode; `newThread({ temporary })` picks one.

`TemporaryChatToggle` and `TemporaryChatNotice` are the switch and the line on their own, for a
header of your own; `useTemporaryChat()` (`@supersolutions/super-chat-react`) gives
`{ temporary, persisted, setTemporary }` with no markup. Labels `temporaryChat` and
`temporaryChatNote(saved)`, with zh-TW.

### Memory that forms on its own (extraction)

The `remember` tool saves what the model decides to save, mid-answer. An extractor is the other
half: after each finished turn, off the critical path, a cheap model reads the last few messages
and the facts already kept and proposes facts worth keeping, as structured output.

```ts
import { createMemoryExtractor } from "@supersolutions/super-harness-core";

const extractor = createMemoryExtractor({ provider, model: "gpt-4.1-mini", store });   // approval: "queue" by default
const client = new AgentClient({ ...config, onTurnComplete: extractor.afterTurn });

<MemoryPanel store={store} suggestions={extractor.suggestions} />   // "Suggested": Remember / Dismiss
```

Every proposal is held to the `remember` tool's rules and merged against what is kept:

- **Keys are normalized** (`normalizeMemoryKey`: "Preferred Language", `preferred_language` and
  `preferred-language` are one key), checked against `allowKeys` (a list or a function, as on the
  tool) and `maxKeyChars`; values against `maxValueChars` (500).
- **Duplicates are dropped**: a proposal that says what a kept fact says (or what another proposal
  in the same reply says) writes nothing.
- **Same topic, updated in place**: a proposal whose key or value is close to a kept fact
  (`memorySimilarity`, word overlap at `similarity` 0.6 or more) is written under the kept fact's
  key, so the list never holds two versions of one preference. The overlap is lexical; pass
  `isSameFact(kept, proposed)` to decide with embeddings or a model instead.
- **The person's own facts win**: a fact with `source: "user"` is never overwritten automatically
  (in the queue it is offered, showing what it replaces); shared facts are never written.
- At most `maxFactsPerTurn` (3) per turn; `maxStoreEntries` stops new keys once a scope is full.
- **Nothing is kept without the person, by default.** `approval` defaults to `"queue"`: what
  survives is held in `extractor.suggestions`, listed under "Suggested" (「建議記住」) in
  `MemoryPanel`, until the person accepts it (written then, with `source: "model"`) or dismisses
  it (not proposed again). `approval: "auto"` is the opt-in for a host that wants facts written
  straight away with `source: "model"`, without asking; a person's own facts are then skipped
  rather than offered.

`afterTurn` schedules and returns; extractions for one scope run one at a time and a turn that
ends while one runs is read after it (the newest only). `extract(messages, { vars })` runs one
directly, e.g. on a server after its own turn, and never rejects: a failure goes to `onError`.
A temporary chat is never read. `onExtract` sees what happened to each proposal (`saved`,
`updated`, `queued`, or `skipped` with a reason). `AgentClient`'s new `onTurnComplete` is the hook:
called on a later tick after a turn finishes and is committed, not for a failed or stopped turn.

In the manager, `useMemoryManager(store, { suggestions })` and
`createMemoryManager(store, { suggestions })` add `suggestions`, `acceptSuggestion(id)` and
`dismissSuggestion(id)`. Labels `memorySuggested`, `memoryAccept`, `memoryDismiss` and
`memoryReplaces`, with zh-TW ("建議記住", "記住", "略過").

### Memory in one call: presets

Memory is a source (into the `ContextBuilder`), tools (into the `ToolRegistry`) and, for some
agents, a skill. `AgentClient` takes those registries already built, so memory is not a client
option; `memoryPreset` returns the parts, named consistently (the layer's footer names the write
tool, the skill names both tools), and you put each where it belongs. The preset never picks a
tool tier: that stays your decision, as for every other tool.

```ts
import { createLocalMemoryStore, memoryPreset } from "@supersolutions/super-harness-core";

const memory = memoryPreset("preferences", { store: createLocalMemoryStore("myapp:memory") });

registry.registerAll(memory.tools, ["observer"]);   // remember + recallMemory
new ContextBuilder({ sources: [memory.source], skills: new SkillRegistry(memory.skills), ... });
```

| Preset | Layer | Tools | Skill |
| --- | --- | --- | --- |
| `preferences` | "The user's saved preferences", at most 20 facts | `recallMemory` (ranked by `about`), `remember` (values up to 500 characters) | none |
| `companion` | "What you remember about this person", at most 30 facts | `recallMemory`, `remember` | `companion-memory`, always on: recall before answering, keep what matters, bring it up gently |
| `readonly` | your facts, "Treat these as given. You cannot change them" | none (recall on request: `recall: {}`) | none |

Every part can be adjusted: `source`, `remember` and `recall` options are merged over the
preset's (`false` leaves a tool out), and `skill` is merged over the preset's skill or turns
one off (`skill: false`). `readonly` never includes `remember`, whatever is passed. The result is
`{ preset, store, source, tools, toolNames, skills }`. The playground's run page uses
`preferences`; Milo uses `companion` with its own persona skill instead of the preset's.

### Starting facts (seed)

Both built-in stores take `seed`, a `{ key: value }` object or a `[{ key, value }]` list. Seeded
facts carry `source: "seed"` and the first one is listed first.

```ts
const store = createLocalMemoryStore("myapp:memory", { seed: { "preferred-language": "繁體中文" } });
```

A seed is written once, into a store that has never been written: a new in-memory store, or a
localStorage key that does not exist yet. It never overwrites an edit, and after the person clears
everything the key holds `{}`, so the seed does not come back on reload. For a store of your own,
`seedMemory(store, seed, vars?)` writes the seed when that scope lists nothing (it cannot tell
"never written" from "cleared", so it seeds again after a clear).

### Who wrote a fact

`MemoryEntry` has an optional `source`: `"model"` (the `remember` tool), `"user"` (an edit in the
memory screen), `"seed"`, or `"shared"` (below). `set` takes it as a fourth argument,
`set(key, value, vars, { source })`, and `restore` keeps it. Both built-in stores keep it; a store
that does not simply returns entries without it. `MemoryPanel` shows it as a quiet word beside the
time ("Edited by you", "Preset", "Shared"; zh-TW「你編輯過」「預設」「共用」), and nothing for the model's
own facts.

### Memory per user, workspace or agent (scopes)

Every store call takes the `vars` the agent runs with; the built-in stores ignore them.
`scopedMemoryStore` gives them a meaning: `scope(vars)` names a scope, and each scope is its own
store, made on first use by `create`. So each scope keeps its own cap, its own seed and its own
change feed.

```ts
import { createLocalMemoryStore, createMemoryMemoryStore, scopedMemoryStore } from "@supersolutions/super-harness-core";

const store = scopedMemoryStore({
  scope: (vars) => vars.userId as string | undefined,
  create: (userId) => createLocalMemoryStore(`myapp:memory:${userId}`, { seed: { tone: "Friendly." } }),
  // Optional: read-only facts every scope sees, under its own.
  shared: createMemoryMemoryStore({ seed: { units: "Use metric units." } }),
});

const memory = memoryPreset("preferences", { store });
const client = new AgentClient({ ..., vars: { userId } });
<MemoryPanel store={store} vars={{ userId }} />
```

- With no scope (the function returns `undefined`, `null` or `""`), reads see only the shared
  facts and writes throw, so a fact never lands in a scope nobody named. Return a fallback such
  as `"guest"` to allow them.
- Shared facts are listed after the scope's own, marked `source: "shared"`. A scope's fact with
  the same key hides the shared one (a personal override). Nothing written through the scoped
  store reaches `shared`: writes go to the scope, and removing a key that exists only in `shared`
  does nothing. `MemoryPanel` draws shared facts without edit or delete, and "clear all" leaves
  them.
- `store.forScope(id)` is the store behind one scope, for an admin screen.
- Scope stores are kept for the life of the scoped store. A server with many users should back
  `create` with something that does not hold every user in memory.

A store you wrote that already keeps a row per user does not need this: read `vars` yourself.

### Export and import

```ts
import { exportMemory, importMemory } from "@supersolutions/super-harness-core";

const snapshot = await exportMemory(store, { userId });       // { format: "superchat.memory", version: 1, exportedAt, entries }
download(JSON.stringify(snapshot));

const result = await importMemory(store, fileText, { mode: "merge", vars: { userId } });
// { written, skipped, removed }
```

The snapshot is plain JSON. `importMemory` takes the object or its JSON text and throws a
`TypeError`, before touching the store, for anything that is not a snapshot of a version it reads.

- `merge` (the default) writes a fact when the store does not have its key or has an older one,
  so importing an old backup does not undo newer edits. `replace` removes the scope's facts first.
- Facts keep their `updatedAt` and `source` through `restore`; a store without `restore` gets them
  through `set`, oldest first (same order, today's time).
- Malformed facts, keys over 100 or values over 2,000 characters, and shared facts are skipped and
  counted. Shared facts are never exported.

### Memory on your server

In production the facts live on your server, scoped to the signed-in person. The browser gets a
`MemoryStore` that is only requests; the server decides whose facts they are from its own session.

```ts
// Browser
import { createRestMemoryStore } from "@supersolutions/super-harness-core";
const store = createRestMemoryStore({ baseUrl: "/api/memory" });   // also takes fetch, headers, credentials

// Server: app/api/memory/[[...key]]/route.ts
import { createMemoryHandler, createSqlMemoryStore } from "@supersolutions/super-harness-server/host";
const memory = createSqlMemoryStore({ query: (text, params) => pool.query(text, params), scope: (vars) => vars.userId as string });
const handler = createMemoryHandler(memory, {
  scope: async (req) => {
    const session = await getSession(req);
    return session ? { userId: session.user.id } : false;   // false → 401; a Response is sent as is
  },
});
export { handler as GET, handler as PUT, handler as DELETE, handler as POST };
```

The wire contract, four calls (the handler is mounted at `basePath`, default `/api/memory`):

| Call | Body | Answer |
| --- | --- | --- |
| `GET {base}` | | `MemoryEntry[]`, newest first |
| `PUT {base}/{key}` | `{ value, source? }` | 204 |
| `DELETE {base}/{key}` | | 204 |
| `POST {base}` | `{ entries }` (restore: undo, import) | 204 |

- **Scope comes from the session.** `scope(req)` is required and its `vars` are what every store
  call gets. Whatever the browser sends (`vars`, a header from `headers(vars)`) is at most a hint
  your `scope` checks.
- The handler validates what the `remember` tool does (keys up to 100 characters, values up to
  2,000), bounds the body (`maxBodyBytes`, 1 MiB) and a restore (`maxRestoreEntries`, 500), and
  only lets the browser name `model` or `user` as a fact's writer (`seed` too on restore; `shared`
  never). A store that throws is a plain 500; `onError` gets the error.
- The client store **throws** on a failed call, unlike the REST thread store: the memory screen
  shows what failed, the context builder records a failed source and the turn goes on without
  memory. It notifies its own subscribers after its own writes; call `store.invalidate()` when
  your server tells you something else changed.

`createSqlMemoryStore({ query, scope, table?, maxEntries? })` is a reference store over one table,
a row per fact, written for Postgres through your driver's query function (no dependency).
`memorySqlSchema(table?)` (also `MEMORY_SQL_SCHEMA`) is its `CREATE TABLE`:

```sql
CREATE TABLE IF NOT EXISTS superchat_memory (
  scope      text   NOT NULL,
  key        text   NOT NULL,
  value      text   NOT NULL,
  source     text,
  updated_at bigint NOT NULL,
  PRIMARY KEY (scope, key)
);
CREATE INDEX IF NOT EXISTS superchat_memory_recent ON superchat_memory (scope, updated_at DESC);
```

Every value goes in as a parameter; the table name is checked against a plain identifier pattern.
Past `maxEntries` (500) per scope the oldest facts are evicted on write, like the built-in stores.

### Source and tool options

All optional; without them each behaves as before.

`createMemorySource(store, options)`:

| Option | What it does |
| --- | --- |
| `id`, `priority`, `maxEntries` | Layer id (default `memory`), budget priority (500), facts injected (50). |
| `header`, `footer` | Replace the line above or below the facts; `""` leaves it out. |
| `format(entries, input)` | Draw the whole layer. Return `""` to contribute nothing. `memoryLine(entry)` is the default's one-line, length-bounded rendering; keep its guarantees, since a raw newline in a value reads as more facts. |
| `rank(entries, input)` | Reorder or filter before the cap, for relevance to `input.query`. `rankMemoryByQuery(entries, query)` is a small lexical one (CJK by two-character pieces); `rankMemoryByEmbedding(embedder)` ranks by meaning (below). |

`createRememberTool(store, options)`:

| Option | What it does |
| --- | --- |
| `name`, `description` | Default `remember`. The conversation's "Remembered" note only recognises `remember`. |
| `maxKeyChars`, `maxValueChars` | Defaults 100 and 2,000. The layer clips values at 2,000 whatever this says. |
| `allowKeys` | A list (also sent to the model as the key's `enum`), or `(key) => true \| false \| "refusal the model reads"`. |
| `forget` | `false`: `value` is required and the tool cannot remove facts. |
| `requireApproval` | The tool becomes `side: "confirm"`: the runtime shows an approval card ("Remember this?" / "Forget this?") before each write, and with nobody to ask it does not write. |

`createRecallTool(store, options)` is the read half as a tool, for an agent that should ask for
what it remembers rather than (or as well as) have it all in context. Input `{ about?, key? }`,
output `{ memories: [{ key, value }] }`, `side: "read"`. Options: `name` (default `recallMemory`),
`description`, `limit` (5), `rank(entries, about)`, `loading`, `display`.

### Memory and retrieval by meaning (embeddings)

`rankMemoryByQuery` matches words. With an embeddings endpoint, rank by meaning instead, so "what
should I cook tonight" brings up "vegetarian, allergic to peanuts":

```ts
import {
  createOpenAICompatibleEmbedder, rankMemoryByEmbedding,
  createMemorySource, createRecallTool,
} from "@supersolutions/super-harness-core";

// Any server that speaks OpenAI's POST /v1/embeddings: OpenAI, vLLM, Ollama, LM Studio.
const embedder = createOpenAICompatibleEmbedder({
  baseUrl: "https://api.openai.com", apiKey: process.env.OPENAI_API_KEY, model: "text-embedding-3-small",
});
// Super Router: createSuperRouterEmbedder({ baseUrl, apiKey, service }) from the router package.

const rank = rankMemoryByEmbedding(embedder);
createMemorySource(store, { rank, maxEntries: 12 });
createRecallTool(store, { rank });
```

- `Embedder` is one method, `embed(texts, { signal, vars }) => number[][]`, plus an optional `id`
  naming the vector space. `withEmbeddingCache(embedder)` remembers vectors by text.
- `rankMemoryByEmbedding(embedder, { minScore?, cacheSize?, fallback?, onError? })` embeds each fact
  once per version (cached by key and `updatedAt`; an edit re-embeds) and the query once. When the
  embedder fails, `rankMemoryByQuery` answers instead and `onError` is told: an outage costs
  relevance, never the memory layer. Nothing is dropped unless you set `minScore`.
- `createVectorRetriever({ embedder, index?, scope?, minScore?, chunk?, fallback?, onError? })`
  answers the `Retriever` seam, so it drops into `createRetrievalSource` where
  `createKeywordRetriever` was. `add(docs, { vars })` chunks (by paragraph), embeds and indexes;
  `remove(ids, { vars })` takes doc ids or chunk ids. `scope: vars => vars.userId` keeps each
  person's rows in their own namespace: a read with no scope finds nothing and a write throws.
  `fallback` (say, a keyword retriever over the same docs) answers when the embedder fails.
- `VectorIndex` is the storage seam: `upsert`, `query`, `remove`, optional `get` and `clear`, each
  within a `namespace`. `createMemoryVectorIndex()` is an exact cosine scan in process memory, for a
  few thousand rows. `createPgVectorIndex({ query, table? })` is the same over Postgres with
  pgvector, with no driver dependency: pass `(sql, params) => pool.query(sql, params)`.
  `pgVectorSchema({ dimensions, table?, ann? })` returns the DDL to run once in a migration
  (a `(namespace, id)` primary key, a `jsonb` metadata column and an HNSW cosine index). Server-side only.

### Chunks that say where they came from

`chunkText` cuts a document into pieces of at most `maxChars` (default 1200), between paragraphs first, then after a
sentence (CJK included). Each piece has a `locator`, which travels with the hit: it is shown beside the title in the
evidence layer, and the `citations` card has a `locator` field for it.

```ts
import { chunkText, createVectorRetriever, createKeywordRetriever } from "@supersolutions/super-harness-core";

createVectorRetriever({ embedder, chunk: chunkText });          // locators are "¶3", "¶3–¶5"

// When your parser knows pages, rows or headings, say so and word the locator yourself.
const chunks = chunkText(pages.map((p) => ({ text: p.text, at: p.number })), {
  locator: (from, to) => (from === to ? `page ${from}` : `pages ${from}–${to}`),
});
createKeywordRetriever(chunks.map((c, i) => ({ id: `${fileId}#${i}`, text: c.text, locator: c.locator, title: fileName })));
```

It takes text. Reading a PDF or a scan is the host's job.

### Referencing past chats

Facts are what the person (or the model) chose to save. Past-chat reference is the other half, as
in ChatGPT's "reference chat history": the model sees short summaries of earlier conversations that
bear on what is asked now, with no one having saved anything.

```ts
import {
  createPastChatIndex, createPastChatsSource, createPastChatSearchTool, fromSummarizer,
} from "@supersolutions/super-harness-core";

const pastChats = createPastChatIndex({
  embedder,                                   // optional: without one the index is lexical
  summarize: fromSummarizer(mySummarizer),    // optional: default is a no-model digest
  scope: (vars) => vars.userId as string,     // one index per person
});

// Index when a thread settles, or catch up with the whole store on load / on switching threads.
await pastChats.sync(threadStore, { vars: { userId }, exclude: [openThreadId] });

sources: [
  createPastChatsSource(pastChats, {
    onReference: (refs) => showNote(`Referenced ${refs.length} past chats`, refs), // 參考了過去的對話
  }),
],
tools: [createPastChatSearchTool(pastChats)], // "searchPastChats", a read
```

- `createPastChatIndex({ summarize?, embedder?, index?, scope?, shouldIndex?, maxSummaryChars?, minScore?, onError? })`
  keeps one summary per thread. `summarize(thread, { signal, vars })` is yours: the default
  summarizer, your own model call, or `fromSummarizer(summarizer)` to reuse the compaction
  `Summarizer` over the thread's active branch. Without one, `threadDigest(thread)` is used: the
  person's own messages, clipped, no model call. A thread is summarized once per `updatedAt`; with a
  persistent `index` (pgvector), a new process reads what is already there instead of summarizing again.
- `indexThread(thread, { vars })`, `removeThread(id, { vars })`, `sync(threadStore, { vars, exclude?, limit? })`
  (new and changed threads, newest first, up to 50; threads the store no longer has are dropped),
  `search(query, { vars, limit?, excludeThreadIds?, excludeFirstMessageId? })`, `list({ vars })`, `clear({ vars })`.
- `createPastChatsSource(index, { limit?, maxTokens?, priority?, minQueryLength?, enabled?, currentThreadId?, header?, onReference? })`
  adds a `past-chats` layer (priority 450, between memory and retrieval) with the most relevant
  summaries (3) inside its own budget (600 tokens), each headed by its title, thread id and date so
  the model and the trace can say where a fact came from. `onReference(refs, input)` gets
  `{ threadId, title, updatedAt, score }` for each thread used, for a "referenced past chats" note
  that links back to them. It is called before packing; the trace says whether the layer survived.
- The thread in progress is never referenced: it is left out by `vars.threadId` and, when that is
  not set, by its first message.
- **Opting out.** Per turn or thread: `vars.pastChats = false`, `vars.temporaryChat = true` or a
  temporary chat's `"superchat.temporary"` var turns the source and the tool off (override with
  `enabled`). Per thread, from the index: a thread saved with `meta.temporary` is never indexed,
  `shouldIndex` returning false keeps a thread out (and removes it if it was in), and `exclude` on
  `sync` skips it.
  Per person: `clear({ vars })`.
- An embedder failure falls back to lexical search over the summaries this process holds; a thread
  whose vector could not be written is embedded again on the next `indexThread` or `sync`.

### Your own source

Writing your own is the whole extension point:

```ts
import { estimateTokens, type ContextSource } from "@supersolutions/super-harness-core";

const ticketSource: ContextSource = {
  id: "open-tickets",
  async run({ vars }) {
    const tickets = await db.openTicketsFor(vars.userId as string);
    if (!tickets.length) return {};      // contribute nothing, cost nothing

    const text = tickets.map((t) => `- ${t.id}: ${t.subject}`).join("\n");
    return {
      layers: [{
        id: "open-tickets",
        kind: "environment",           // identity | skills | skill-index | memory | environment | custom
        text,
        tokens: estimateTokens(text),  // you declare the cost; the budget spends it
        priority: 400,                 // higher survives budget pressure longer
      }],
    };
  },
};
```

Returning `{}` is the right move when there's nothing to say. A source that always
contributes is a source that always costs tokens.

## Compaction

When history exceeds its share of the budget, older turns are summarized with a
cheap model and recent ones (`keepRecent`) are kept verbatim.

```ts
import { ContextBuilder, createModelSummarizer } from "@supersolutions/super-harness-core";

new ContextBuilder({
  summarizer: createModelSummarizer(provider, { model: "gpt-4.1-mini" }),
  keepRecent: 8,
});
```

`createModelSummarizer(provider, options)` calls the provider adapter you already configured,
through the same transport. It is **rolling**: the summary of a span is cached against the ids of
the messages it covers, so a turn whose dropped span was already summarized costs no request, and
a turn that drops two more messages sends only those two plus the summary so far ("update it with
what follows"). A branch that leaves the cached path starts from the longest prefix it shares.

| Option | Default | What it does |
| --- | --- | --- |
| `model` | (required) | The model that writes the summary; usually a cheaper one than the agent's. |
| `maxInputTokens` | 12000 | Most transcript tokens in one request. A longer first span is folded in chunks, each rolling the summary forward; one huge message is clipped. |
| `maxSummaryTokens` | 800 | Sent as `maxOutputTokens`. |
| `instructions` | `DEFAULT_SUMMARY_INSTRUCTIONS` | What to keep and drop. The transcript is appended after it. |
| `toolOutputChars` | 300 | Tool outputs are quoted in the transcript up to this many characters (ids live there); `0` leaves them out. |
| `cacheSize` | 16 | Summaries kept, one per covered span. |
| `onSummary(info)` | | `{ summary, covered, reused, calls }` after each summary, for a trace pane or metering. |

`summarizer.clear()` forgets the cache. `buildRollingSummaryPrompt` and `summaryTranscriptLine`
are exported for a host that wants the same framing with its own call. The summary itself is never
persisted: context is derived, and the thread store keeps the full history.

A summarizer of your own is any `(messages, signal) => Promise<string>`:

```ts
new ContextBuilder({
  summarizer: async (messages) => callCheapModel(buildSummaryPrompt(messages)),
});
```

**If the summarizer fails, compaction falls back to trimming.** A summarizer
outage costs context quality; it never costs the user their turn. That fallback
is not configurable on purpose.

Without a `summarizer`, history is trimmed at safe cut points — `safeCutIndex`
never splits a tool call from its result, because a dangling `function_call` with
no output 400s the entire thread permanently.

## Long runs: keep the question, stub old results, count honestly

A tool loop resends everything it has read with every step, and the first thing a plain cut takes
is the oldest message, which in a run is the person's question. Four opt-in tools keep a long run
usable. None changes anything until it is turned on.

**Keep the question** (`pinQuestion: true`). When history is cut, the person's last message is put
back in front of what was kept (after the summary, when there is one), and the rest is compacted
into what is left of the share, so the request is no larger than planned. It acts only when the cut
actually took the question; the trace then carries a warning saying so. With a `summarizer` the
older span is compacted a second time in that case, so the model is called once more for it.

**Stub old results** (`stubToolResults`, `stubOldToolResults(messages, options)`). A result that is
big and from a step more than `keepSteps` (3) back is replaced by `{ stub: true, note, head }`: what
it was, about how big, its first `headChars` (500) characters, and that the tool may be called again
to read it. The step itself stays. Results under `minChars` (2,500) and failed results are never
stubbed. `tools` (names, or `(name, output) => boolean`) says which results may be: leave out a
result a later step quotes word for word. `note` sets the words. The builder does it before
measuring, so the cut comes later or not at all. A run builds its context once and then grows its
own message list, so to stub inside a long run also wrap the provider:

```ts
import { withToolResultStubs } from "@supersolutions/super-harness-core";

const provider = withToolResultStubs(baseProvider, { tools: ["read_document", "search"] });
```

**A message limit on the provider** (`maxMessages` on a provider profile, or
`withMessageLimit(provider, { maxMessages: 100 })`). Some endpoints refuse a request with more than N
messages (Super Router takes 100, the system message included). On a chat-style wire every tool
result is a message of its own, so a loop reaches that long before the token limit. The wrapper
leaves out the oldest messages until the request fits, keeps the person's last message
(`pinQuestion: false` to opt out), and never starts what it keeps with a tool answer whose step it
cut. `count` and `margin` adjust the count (the default is one per message with content plus one per
tool result, which over-counts for a wire that merges tool results); a request that already fits is
passed as it is. `fitToMessageLimit` is the same cut as a function.

**Count tokens the way your model service does** (`createTokenCounter`). `estimateTokens` assumes
1.1 CJK characters per token and 3.7 other characters per token, with a 5% margin. It is the default
and does not change. Where the model service counts Chinese higher, set the ratios and pass the
counter to the builder:

```ts
import { ContextBuilder, createTokenCounter } from "@supersolutions/super-harness-core";

const counter = createTokenCounter({ cjkCharsPerToken: 0.67, otherCharsPerToken: 3.3 });
new ContextBuilder({ counter });
```

`margin` and `fullwidth` (count CJK punctuation and fullwidth forms with the characters) are the other
options. The ratios above are what ONE measurement gave on a Chinese system prompt and tool block
(16,785 input tokens at the model service, 11,543 by the default); they are an example, not a
recommendation. Compare the counter with the `inputTokens` a run reports, for your model and your
text, before relying on a number.

## Card placement

When any card-capable tool is present, the builder appends a placement note to
the instructions. Without it, models narrate "as you can see in the table below"
above a card that renders *above* the text. Override it with `cardPlacementNote`
if your surface puts cards somewhere else.

## Next

- What feeds the `skills` option → **Skills**
- What `toolNames` resolves against → **Tools**
