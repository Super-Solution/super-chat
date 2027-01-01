# Run the agent on your server

By default a turn runs where the client is: `AgentClient` calls `runAgent`, which calls the model
through a transport and runs the tools in this process. Some products cannot work that way. The
loop has to keep going when the tab closes, pick up after a deploy, reach tools that only exist on
the server, or wait a day for someone to approve a step.

For those, the loop lives on your server and the client only follows it. `AgentClient` takes a
`runner` for this: a function that starts a turn on the server and yields what the server reports as
`RunEvent`s. The store, the hooks and the card renderers do not change, because they only ever saw
events.

```
        in this process (default)                 on your server (runner)

AgentClient ── runAgent ── provider         AgentClient ── runner ══ your API ── your loop
     │                                           │
     └── RunEvents ── store ── UI                └── RunEvents ── store ── UI
```

## Give the client a runner

```ts
import { AgentClient, serverRunConfig, type TurnRunner } from "@supersolutions/super-chat-client";
import { parseSSE, type RunEvent } from "@supersolutions/super-harness-core";

const runner: TurnRunner = async function* (messages, config, turn) {
  const response = await fetch(`/api/threads/${turn.threadId}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: turn.kind, message: messages.at(-1) }),
    signal: config.signal,
  });
  if (!response.ok || !response.body) throw new Error(`The server refused the turn (${response.status}).`);

  for await (const frame of parseSSE(response.body)) {
    yield JSON.parse(frame.data) as RunEvent; // or map your own event names to RunEvents here
  }
};

const client = new AgentClient(serverRunConfig({ runner, cards, threadStore }));
```

`serverRunConfig` fills the parts of the config that describe a local loop (provider, context
builder, tools) with inert values. Nothing in a server-run turn reaches them, and the provider
refuses with a sentence if something tries.

The runner is called with:

| argument | what it is |
| --- | --- |
| `messages` | The active path of the thread, the new user message last. A server that keeps its own history needs only that last one. |
| `config.signal` | Aborts when the client stops reading this turn. Pass it to `fetch`. |
| `config.onUserDecision` | Resolves with the person's answer to a card. See [Cards that wait](#cards-that-wait-for-the-person). |
| `config.forceSkillIds` | Skills the person pinned for this turn, if your server has the same notion. |
| `turn.threadId` | The thread, as the client knows it. |
| `turn.kind` | What started the turn: `send`, `regenerate`, `edit`, `surface-event` or `resume`. |
| `turn.stopRequested` | Whether the person asked for the stop. See [Stop is not leave](#stop-is-not-leave). |

`createRunRunner` also sends `userTurn` with `regenerate` and `edit`: which of the person's messages is replaced,
counted from 0. Super Harness's run routes redo the conversation from there.

A throw becomes the turn's error. If your server cannot do something the client offers, such as
`regenerate` on a history it does not fork, throw from that kind and hide the control.

## What to yield

The same events `runAgent` yields, with the same ordering rules (they are at the top of
`runtime/events.ts` in Super Harness). A minimal turn is:

```
run-start → text-delta … → run-finish
```

A tool the server ran is `tool-call` then `tool-result` with the same `callId`. A card is `card`.
Usage for the turn goes on `run-finish`, which is also what marks the turn done; a turn that failed
on the server is `error` (with `recoverable: false`) followed by `run-finish` with
`finishReason: "error"`.

When the generator returns, the client commits what it folded as one assistant message, exactly as
it does for a local turn.

## Cards that wait for the person

A step that needs approval, or a question with choices, suspends the turn on the server. The runner
shows the card, waits for the answer through the client, passes it on, and says so:

```ts
yield { type: "awaiting-user", callId, card };
const action = await config.onUserDecision!(callId, card);   // resolved by client.respond(action)
await fetch(`/api/turns/${turnId}/cards/${card.id}`, { method: "POST", body: JSON.stringify(action) });
yield { type: "user-responded", callId, action };
```

Await `onUserDecision` once for each `awaiting-user` you yield. Give the card a `callId`; it is how
the answer finds its way back.

### When the person says no

A declined approval is told to the model and the run goes on. The tool does not run; its result is
`{ error: "The user declined." }` with `failure: "denied"`, the model reads it on the next step and
decides what to do (usually to say what was left undone). The run does not end on its own, and the
default stop conditions do not end it. A product that treats a "no" as the end of the turn adds
`userDeclined` to `stopWhen`; it fires on a declined runtime approval, on a tool that asks for itself
and returns `{ cancelled: true }`, and on a declined `visualize` card, and not on a host that
cannot ask. A host that has no way to ask never shows a card: the result is `denied` at once, with a
different message.

## Stop is not leave

`config.signal` aborts in two different situations, and a server-run turn must treat them
differently:

| what happened | `turn.stopRequested` | a pending `onUserDecision` | what the server should do |
| --- | --- | --- | --- |
| The person pressed stop, or cleared the thread | `true` | resolves as a `cancel` answer | cancel the turn |
| The person opened another thread | `false` | rejects with an `AbortError` | nothing: the turn keeps running |

```ts
try {
  for await (const frame of parseSSE(response.body)) yield JSON.parse(frame.data) as RunEvent;
} finally {
  if (turn.stopRequested) void fetch(`/api/turns/${turnId}/cancel`, { method: "POST" });
}
```

Closing the tab aborts nothing. The turn carries on, and the next page load can follow it.

## Follow a turn that is already running

After a reload, or when the server started a turn by itself, call `resume()`:

```ts
if (thread.hasLiveTurn) await client.resume();
```

The runner is called with `kind: "resume"`. It connects to the live turn and yields its events. The
client was not there for the beginning, so the first thing to yield is usually a `run-snapshot`:

```ts
yield { type: "run-snapshot", parts, cards, usage, steps };
```

A snapshot **replaces** what the client holds for the turn: the content parts so far, the cards so
far, and optionally the usage and step count. Tool calls it shows as `running` are pending again;
argument previews are dropped. The same event recovers a stream that dropped mid-turn when your
server cannot replay every event the client missed: reconnect, yield a snapshot, carry on.

Keep the server's run ID stable across the original stream and replay. Include it in `run-start`
before the snapshot when reconnecting. If the client already saved a partial reply for that run,
the snapshot updates that reply in place. `run-finish` also identifies the replay if the runner
starts directly with a snapshot and reaches the end.

If a card was waiting when the snapshot was taken, yield `awaiting-user` for it again after the
snapshot, and await `onUserDecision` again.

Yielding nothing means there was nothing to follow, and the thread is left as it was. The thread
reads as running until the runner returns, so call `resume()` when you have reason to think a turn
is live rather than on every mount. On a client without a `runner` it does nothing.

## Durable runs, ready made

Everything above is a contract you can serve yourself. The server package also serves it: a turn is queued, a worker
drives `runAgent`, and every event and checkpoint goes to a store. A closed tab, a dropped connection or a deploy loses
nothing.

```ts
// server
import { createRunHandler, createRunHost, createSqlRunStore, runSqlSchema } from "@supersolutions/super-harness-server/host";

await query(runSqlSchema(), []); // once; two tables, Postgres

const runs = createRunHost({
  store: createSqlRunStore({ query }), // (text, params) => Promise<{ rows }>
  // The config for one run. Called again when a run is taken over, so build it from what it is given.
  prepare: ({ subject }) => ({ provider, model, contextBuilder, tools, toolResolution, vars: { userId: subject } }),
  // Save the answer. May be called again for the same run: write by `id`.
  onFinish: ({ id, threadId, state }) => threads.saveReply(id, threadId, state.parts, state.cards),
});
runs.work(); // in every process that runs turns
process.once("SIGTERM", () => void runs.stop()); // hands unfinished runs to another process at once

export const handle = createRunHandler(runs, {
  subject: (req) => sessionUserId(req) ?? false,
  // Check the thread is theirs and load ITS history; a history taken from the browser can say anything.
  turn: async (body, subject) => {
    const thread = await threads.ownedBy(subject, body.threadId);
    if (!thread) return new Response(null, { status: 404 });
    return { threadId: thread.id, messages: await threads.append(thread.id, body.message) };
  },
});
```

```ts
// client
import { AgentClient, createRunRunner, serverRunConfig } from "@supersolutions/super-chat-client";

const client = new AgentClient(serverRunConfig({ runner: createRunRunner(), cards, threadStore }));
```

`createRunRunner` starts the turn, follows its events and, when the connection drops, asks again from the last number
it saw. `resume()` picks a live turn up after a reload, a waiting card included. Stop cancels the run; opening another
thread does not.

### Tools on the person's screen

An agent's declared tool with `client: true` acts on what the person has open, so the server waits and the app runs
it. Give the runner what runs them; a call it answers shows no card. With a plugin, both ends come from the plugin:

```ts
// server: the agent shows the plugin's cards and declares its tools
import { pluginCardKinds, pluginClientTools } from "@supersolutions/super-chat-plugin/headless";
const agent = { id: "analyst", model, instructions, tools: ["cards"], cardKinds: pluginCardKinds(chartPlugin), customTools: pluginClientTools(chartPlugin) };

// browser: the screen runs them
import { runPluginTools } from "@supersolutions/super-chat-plugin/headless";
createRunRunner({ url: "/api/agents/analyst/runs", clientTools: runPluginTools(chartPlugin) });
```

A tool the plugin marks `confirm` asks on an approval card first. Your own `clientTools` is a function of
`{ callId, name, input, approved, resumed, signal }` that returns the result, or `undefined` for a call that is not
its own. `resumed` is a turn picked up after a reload, where the call may have run already: `runPluginTools` then
runs only tools that read, and any other waits until the person stops the turn.

What holds:

- **The log has no gaps.** Events are numbered 1, 2, 3, … per run, written with the checkpoint that goes with them, and
  only by the worker that holds the run.
- **One unfinished run per thread.** A second start answers 409.
- **A dead worker's run is continued** when its lease runs out (`leaseMs`, 30 s). The new worker resumes from the
  checkpoint and logs a `run-snapshot` first, so a follower drops the half-written step before it is written again.
- **It ends.** After `maxAttempts` (5) a run that keeps killing its worker is finished as failed.
- **A card can wait for days.** A waiting run does not count against `concurrency`; its worker keeps holding it, and a
  restart takes it over and asks again.
- **The system prompt and metering records stay on the server.** The default `publish` (`publicRunEvent`) drops
  `context-built` and `metering`. Pass your own to send or hide more. Meter with `RunConfig.meter`, in `prepare`.

What does not:

- Tools are **at-least-once** across a takeover, and a model step that had not answered is asked again (and billed
  again). Use the `callId` as the idempotency key of a tool that writes.
- A follower served by another process than the worker learns of new events by polling (`pollMs`, 500 ms).
- Runs need a process that stays up. On a serverless platform, run `work()` on a worker service; the routes can stay.
- Finished runs stay in the tables until you delete them (and their `_events` rows).
- `mode: "background"` jobs are resumed by their job handle, not by this.

`createMemoryRunStore()` keeps runs in one process, for development and tests. Any other database is a `RunStore`
(`run-store.ts` states the three rules it must keep).

## Survive a restart

If you write your own server loop, this is the piece to build on. A turn on a server can outlive the process running it: a deploy, a crash, a worker that is recycled
while the person is still deciding on an approval card. `runAgent` can say what a new process needs
and pick the run up again.

```ts
let saved: RunCheckpoint | undefined;
for await (const event of runAgent(messages, { ...config, onCheckpoint: (cp) => (saved = cp) })) {
  await store.appendEvent(turnId, event);
  if (saved) await store.saveCheckpoint(turnId, saved); // plain JSON
}

// In the next process, for a turn that never reached run-finish:
const checkpoint = await store.loadCheckpoint(turnId);
for await (const event of runAgent(messages, { ...config, resume: checkpoint })) {
  // run-resumed, then only what the checkpoint was waiting for
}
```

`onCheckpoint` is called after every change of state: a step starts, tools are dispatched, a result
or an approval comes back, a card starts waiting. Keep the latest one. `resume` takes the **same**
`messages` and config the run started with; the checkpoint carries the messages the run itself has
written since (`checkpoint.messages`, card payloads kept), the usage so far, what the stop conditions
and the repeat guard remember, and the step in progress. The resumed run starts with `run-resumed`
instead of `run-start` and repeats no event, except `awaiting-user` for a card still waiting. It:

- asks the model again for the unfinished step, when the model had not answered (it costs a second
  call; the step counts once);
- runs again only the tools with no recorded result, with the **same `callId`**, so a tool that
  writes can use it as an idempotency key. Tools are at-least-once: one may have finished just
  before the crash;
- runs a confirm tool the person already approved without asking again, and announces a card the
  person had not answered yet with `awaiting-user`, then waits on `onUserDecision`.

A checkpoint this version cannot continue (another `state.v`, an unknown `phase`) is refused: the
generator throws before it emits anything. `checkpoint.state` is Super Protocol's agent-loop state
(`docs/AGENT-LOOP.md` there), so another implementation of the loop can read it. A background job
(`mode: "background"`) is resumed by its own job handle (`onJobHandle`), not by the checkpoint.

## Models that go round in circles

A model that calls the same tool with the same arguments again usually learns nothing new from the
second answer. `repeatGuard: true` blocks it: the call is not run and not asked about, the model
reads a `denied` result telling it to use the earlier one or change the arguments, and a
`repeat-blocked` event (kept in `RunState.repeats`) goes out for the inspector and your logs. Inputs
are compared as JSON values (key order does not matter), across the whole run, and a call counts as
made whatever came of it: a failure or a person's "no" included. `{ maxIdentical: 3 }` lets three
identical calls through before blocking. With `consecutiveFailures(n)` in `stopWhen`, a run that
keeps repeating itself ends instead of using up `maxSteps`. It is off by default; `AgentClient` takes
the same option.

## Text that leaves for another service

A tool that searches the web or calls a vendor sends words the model wrote from the person's conversation. Wrap it with
`withEgressGuard` and give the host's own rules:

```ts
import { createEgressGuard, egressRules, withEgressGuard } from "@supersolutions/super-harness-core";

const guard = createEgressGuard({
  maxChars: 200,
  rules: [egressRules.email, egressRules.url, egressRules.longNumber, { kind: "phone", action: "redact", find: /\b09\d{8}\b/g }],
});
const search = withEgressGuard(webSearch, { guard, fields: ["query"], onCheck: (e) => audit(e) });
```

A `refuse` rule stops the whole text (the model reads a `denied` result and the tool does not run); a `redact` rule removes each
match and goes on; text that is empty, too long, or has too little left is refused too. Results and the `onCheck` event name the
kinds and counts, never the text. The kit ships only the rules that are the same everywhere (email, link, long digit runs):
names, ID numbers and phone formats differ by country and trade, so they are yours. **It is a heuristic filter, not a promise**:
a bare name in prose passes, so pin your rules' misses in tests.

## Before the answer is accepted

A model sometimes stops early: it asks which file to read, reads one of fifteen and writes as if it
had read all. `beforeFinish` is called each time a step ends without a tool call, before the run
takes that as its answer:

```ts
runAgent(messages, {
  ...config,
  beforeFinish: ({ text, step, nudges, messages }) =>
    looksUnfinished(text, messages)
      ? { action: "nudge", message: "Read the files you listed before you answer.", reason: "unread files" }
      : undefined, // or { action: "accept" }
  maxFinishNudges: 3, // default
});
```

The hook only decides; what counts as unfinished, and the words of the reminder, are yours, and the
kit adds none. A `nudge` appends the message as a user message (marked `metadata.superchat:
"finish-nudge"`, `isFinishNudge`), emits a `finish-nudge` event (kept in `RunState.nudges`), and runs
another step. A reminder uses a step of `maxSteps`, is not sent when no step is left, and at most
`maxFinishNudges` (3) are sent in a run; the count is read back from the messages, so a resumed run
keeps it. A hook that throws, or returns nothing, accepts the answer. It never rewrites an answer and
never marks one as verified. Off unless set.

What this does not do, and how it would fit:

- **A silence timeout on a step** is `withIdleTimeout` (see [Long runs](long-runs.md)): it aborts the call with a retryable `AgentError("timeout")`; retrying is still yours.
- **A retry of a step whose stream broke.** `runAgent` ends the run on a provider error. Retrying the
  step needs a rule for the partial text already shown (drop it, or keep it and ask the model to
  continue), so it is a decision for the host's UI before it is a switch here.
- **A fall back to the last good answer.** When a later pass (a reminder, a second look) fails, the host
  can show the earlier answer instead of the error; the earlier answer is in the events it already
  recorded, so this stays in the host.

## History

The server owns the conversation, so load threads from it. Pass a `threadStore` whose `load` reads
your API (`createRestThreadStore` covers the common shape), and make `save` a no-op if the server
already records each turn. `client.openThread(id)` then shows a stored thread, and `resume()`
follows its live turn if it has one.

## Limits

- A surface's **tool** actions run tools in this process, and a server-run client has none, so they
  are refused. Its **event** actions reach the runner as a turn of kind `surface-event`.
- Background jobs (`jobStore`, `resumeBackgroundJobs`) are the provider-side mechanism for a local
  loop. A server-run turn does not need them: the turn itself outlives the page.
- The context trace and the tool list in the inspector hooks are empty unless your server sends
  `context-built`.
