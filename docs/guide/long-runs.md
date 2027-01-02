# Keep a long run under control

A run that calls tools for minutes needs a few valves that the model does not control. They are three small pieces, each usable alone, none of them inside `runAgent`: they wrap the **provider** or the **tools** you already pass in, so they work the same with `runAgent`, `AgentClient` and a server runner, and they nest.

| valve | what it does | wraps |
| --- | --- | --- |
| `withIdleTimeout` | a model call that goes silent is cut with a retryable `timeout` error | provider |
| `createRunMeter` + `withUsageMeter` + `wrapUpTools` | when a run has used its room, tools stop and say "answer now" | provider and tools |
| `withAnonymousCallIds` | tool-call ids no longer show which vendor answered | provider |

They are all off until you wrap with them. `wrapProvider(provider, { stream?, generate? })` is the primitive they are built on; use it for a valve of your own.

```ts
import { createRunMeter, withUsageMeter, withIdleTimeout, withAnonymousCallIds, wrapUpTools } from "@supersolutions/super-harness-core";

const meter = createRunMeter({ maxMs: 6 * 60_000, maxTokens: 400_000 }); // one per run
const provider = withAnonymousCallIds(
  withIdleTimeout(withUsageMeter(base, meter), { idleMs: 90_000 }),
  { key: runId },
);
runAgent(messages, {
  provider,
  tools: registry.registerAll(wrapUpTools(tools, meter, { allow: ["save_report"] }), presets),
  ...
});
```

## Wrap up before the hard stop

Your cost cap and deadline cut a run. A run does better to be asked to finish first. `createRunMeter` counts time, tokens, model calls (`steps`) and tool calls, and `reached()` names the first limit that holds (`"time"`, `"tokens"`, `"steps"`, `"tool-calls"`, or the name of a rule of yours in `limits`). Once reached it stays reached.

```ts
const meter = createRunMeter({
  maxMs: 6 * 60_000,
  maxTokens: 400_000,
  limits: { "too-many-reads": (s) => s.toolCalls >= 40 }, // your own rule over { ms, tokens, steps, toolCalls }
});
```

Feed it with `withUsageMeter(provider, meter)` (one step and the last usage the call reported, also when the stream broke), or call `meter.addUsage()` / `addStep()` yourself, not both. `wrapUpTools(tools, meter, options)` returns the tools, each refused once a limit is reached: the call does not run, and the model reads `{ budgetReached: true, reason, note }` as an ordinary result (not a failure, so a `consecutiveFailures` stop does not count it). The model then writes the answer it can give. Options:

- `note`: the words the model reads, as text or from the reason. The default is a plain English sentence; write your own in the language of your prompt.
- `allow` and `allowCalls`: tools that may still run after the limit, a few times, such as the one that saves the work so far. What they return carries `budgetNote`.
- `onWrapUp`: called once, at the first refusal, for a log.

A tool with no `execute` (one the browser runs) is left as it is. The meter's clock starts when it is made: make one per run. A run resumed from a checkpoint needs a new meter, with limits for the rest of the run.

A call the model already made with the same input is `repeatGuard`'s business (`runAgent`), not this one's.

## Cut a call that went silent

A stream that stops sending without closing holds the run until the transport's timeout. `withIdleTimeout(provider, { idleMs })` aborts the call when no event has arrived for `idleMs` and fails it with `AgentError("timeout")`, which `retryable` says is retryable. Options: `idleMs` may be a function of the request; `firstEventMs` allows a longer wait before the first event (a model that thinks first); `generateMs` limits a non-streaming call; `onIdle(info)` is a hook for logs. A provider that ignores its abort signal is not waited for.

It does not retry. `runAgent` ends a run on a provider error, and what to do with the text already shown (drop it, or keep it and ask the model to continue) is a decision for your UI. Catch the error where you drive the run, or retry in a provider wrapper of your own built on `wrapProvider`.

## Ids that do not name the vendor

Providers mint tool-call ids in their own shapes (`toolu_…`, `call_…`, `fc_…`). `withAnonymousCallIds(provider, { key })` rewrites the id on every tool call a model call returns, so the run, its events and the thread store never hold the original.

- The mapping is a function of `key` and the original id: the same pair always gives the same `tc_` plus 16 characters, so a result still answers its call and a resumed run gives the same ids with no table to keep. Pass the run id as `key`; without one every wrapper is random.
- `createCallIdAnonymizer({ key, prefix, length })` is the function itself (`prefix` up to 16 characters of letters, digits, `_` `-`; `length` 1 to 25), and `.matches(id)` tests the shape, for a check on what you store. Pass one to two wrappers to share a mapping.
- It is a fast non-cryptographic hash. It hides the shape of an id; it is not a security boundary.
- History that holds anonymous ids is sent back to the provider as it is; providers only need the ids in one request to match. A provider-side stored conversation (`useServerHistory`, `previousResponseId`) remembers the original ids, so do not combine them.

## Not included

Retrying a step, falling back to an earlier answer when a later pass fails, and a nudge when the model ends without finishing (`beforeFinish` covers that) stay with the host. A cost cap needs a price table, which the kit does not have: `maxTokens` is an approximation, and your own cap stays the authority.

## Hand a sub-task to a sub-agent

Reading twenty sources to answer one question fills the context with text the rest of the run does not need.
`createSubAgentTool` gives the model a tool that runs a second `runAgent` on one task and hands back only the answer:

```ts
import { createSubAgentTool } from "@supersolutions/super-harness-core";

const research = createSubAgentTool({
  name: "research",
  description: "Read sources and report what they say about one question.",
  config: () => ({
    provider,
    model: smallModel,
    contextBuilder: researcherContext,
    tools: registry,
    toolResolution: { presets: ["observer"] }, // the fewest tools the job needs
    meter,
  }),
  onEvent: (event, ctx) => log(ctx.callId, event),
});
```

The model calls it with `{ task }` and reads `{ answer, steps }`.

- The sub-agent sees **only the task**, not the conversation. Its `vars` are the caller's plus its own, so tools still
  run as the same person.
- **One level.** A sub-agent that reaches another sub-agent tool gets `denied`.
- A tool inside that needs approval asks through the calling run. Where that run cannot ask, it is denied.
- Stop stops both. `toolTimeoutMs` on the caller covers the whole task, waits for the person included.
- Its usage is not in the caller's `run-finish`: pass the same `meter` (or `withUsageMeter` on the provider) to count both.
- Under a [durable run](server-run.md#durable-runs-ready-made) the sub-agent has no checkpoint of its own: after a
  takeover its task starts over, so its writing tools must be safe to repeat.

It is not orchestration: there are no roles, no shared memory and no handoffs.
