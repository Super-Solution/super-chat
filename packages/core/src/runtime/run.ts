// The agent loop.
//
// One async generator drives all three modes (stream / sync / background) so
// there is exactly one place where "call model → run tools → loop" lives. The
// modes differ only in HOW a step's result is obtained:
//
//   stream     — SSE, deltas surface immediately
//   sync       — one request/response
//   background — provider-side job + polling; survives a closed tab
//
// Everything after that — tool dispatch, card suspension, stop conditions,
// history append — is identical, which is the point.

import { assistantMessage, messageText, nextId } from "../content/parts.js";
import type { ContentPart, FinishReason, Message, Usage } from "../content/types.js";
import { stripCardPayload, type Card, type CardAction, type CardSpec } from "../cards/types.js";
import { makeCard } from "../cards/registry.js";
import type { ContextBuilder } from "../context/builder.js";
import { AgentError, toAgentError } from "../errors.js";
import type { GenerateResult, NormalizedRequest, Provider, StreamEvent } from "../providers/types.js";
import type { ToolRegistry } from "../tools/registry.js";
import { resolvePartialCard, resolveToolLoading, type ToolDefinition, type ToolResolution } from "../tools/types.js";
import { PartialJsonParser } from "../tools/partial-json.js";
import { awaitJob } from "./jobs.js";
import { executeToolCalls, USER_DECLINED, type ToolCallOutcome, type ToolCallRequest } from "./execute-tools.js";
import {
  assertResumable,
  providerView,
  RepeatGuard,
  repeatGuardLimit,
  repeatMessage,
  type AgentLoopState,
  type CheckpointResult,
  type RepeatGuardOptions,
  type RunCheckpoint,
} from "./checkpoint.js";
import { EventChannel } from "./channel.js";
import type { RunEvent, RunMode } from "./events.js";
import {
  combineMeteringSources,
  deliverMetering,
  usageSource,
  type MeterSink,
  type MeteringRecord,
  type MeteringSource,
} from "./metering.js";
import { shouldStop, type StopCondition } from "./stop.js";
import { DEFAULT_MAX_FINISH_NUDGES, FINISH_NUDGE_MARK, isFinishNudge, type BeforeFinish } from "./finish-hook.js";
import { foldSurfaces, SurfaceLedger } from "../surfaces/ledger.js";
import { surfaceActionTools } from "../surfaces/action-run.js";

export type RunConfig = {
  provider: Provider;
  model: string;
  contextBuilder: ContextBuilder;
  tools: ToolRegistry;
  toolResolution: ToolResolution;
  mode?: RunMode;
  maxSteps?: number;
  stopWhen?: StopCondition[];
  vars?: Record<string, unknown>;
  temperature?: number;
  maxOutputTokens?: number;
  reasoning?: NormalizedRequest["reasoning"];
  // Pass-throughs to NormalizedRequest — the adapter implements all of these;
  // without this block no runAgent caller could ever set them.
  toolChoice?: NormalizedRequest["toolChoice"];
  /** Provider-hosted tools (web search, code interpreter), keyed by provider id. */
  providerTools?: NormalizedRequest["providerTools"];
  responseFormat?: NormalizedRequest["responseFormat"];
  topP?: number;
  stopSequences?: string[];
  /** Provider-side conversation storage opt-out (OpenAI `store`). */
  store?: boolean;
  metadata?: Record<string, string>;
  /** Usage delivery target. Pricing and persistence belong to the host. */
  meter?: MeterSink;
  /** Host-only dimensions copied onto metering records, never sent upstream. */
  meteringMetadata?: Readonly<Record<string, string>>;
  /** The per-provider escape hatch, keyed by provider id. */
  providerOptions?: NormalizedRequest["providerOptions"];
  toolTimeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Resolve an interactive card. The host shows it and returns the user's
   * answer. Absent means interactive cards auto-decline rather than hang.
   */
  onUserDecision?: (callId: string, card: Card) => Promise<CardAction>;
  /** Execute a tool that has no `execute` (browser-side capabilities). */
  onHostTool?: (call: ToolCallRequest) => Promise<unknown>;
  /** Persist a background job handle so a reload can resume it. */
  onJobHandle?: (handle: NonNullable<GenerateResult["responseId"]> extends string ? unknown : never) => void;
  /** Skills the user pinned in the UI. */
  forceSkillIds?: string[];
  /**
   * Chain via the provider's stored response instead of resending history.
   * Only used when the provider supports it; cuts input tokens dramatically on
   * long tool loops.
   */
  useServerHistory?: boolean;
  /**
   * The working copy of this conversation's surfaces. A client passes one so
   * edits the person makes mid-run are visible to `readSurface`; without it the
   * run derives its own from `messages`.
   */
  surfaces?: SurfaceLedger;
  /**
   * Block a call the model already made: same tool, same input (key order ignored), earlier in this run. The
   * blocked call never runs and is never asked about; the model reads a `denied` result telling it to use the
   * earlier result or change the arguments, and a `repeat-blocked` event goes out for inspectors. A call counts as
   * made whatever came of it, a failure or a person's "no" included. Off by default. `true` blocks the second
   * identical call; `{ maxIdentical: n }` lets `n` through first. Pair it with `consecutiveFailures` to end a run
   * that keeps going round.
   */
  repeatGuard?: boolean | RepeatGuardOptions;
  /**
   * Called when the model ends a step without calling a tool, before the run accepts that as its answer. Return
   * `{ action: "nudge", message }` to send the model back with one reminder (a user message) for another step; return
   * nothing, or `{ action: "accept" }`, to finish. A `finish-nudge` event goes out for each reminder. The hook decides
   * and the kit says nothing of its own. A nudge uses a step of `maxSteps`, is not sent when no step is left, and at
   * most `maxFinishNudges` are sent (default 3). A hook that throws accepts the answer. Off by default.
   */
  beforeFinish?: BeforeFinish;
  /** The most reminders `beforeFinish` may send in one run. Default 3. */
  maxFinishNudges?: number;
  /**
   * Receives the run's state after every change (a step starts, tools are dispatched, a result or an approval
   * arrives, a card starts waiting on the person). Plain JSON: keep the latest, and pass it back as `resume` to
   * continue the run in a new process. Called synchronously; an error it throws is ignored.
   */
  onCheckpoint?: (checkpoint: RunCheckpoint) => void;
  /**
   * Continue a run from a checkpoint instead of starting one. Pass the SAME `messages` and config the run started
   * with. The run emits `run-resumed` (not `run-start`) and re-issues only what the checkpoint was waiting for:
   * the model call of the unfinished step, the tools with no recorded result (same `callId`; tools are
   * at-least-once), or the approval card still waiting on the person. A checkpoint this version cannot continue
   * is refused: the generator throws before emitting anything.
   */
  resume?: RunCheckpoint;
};

/** The tool phase of the step in progress, as a checkpoint records it. */
type StepTools = {
  stepFinish: FinishReason;
  calls: ToolCallRequest[];
  results: (ToolCallOutcome | CheckpointResult)[];
  approved: Set<string>;
  asking?: string;
};

export async function* runAgent(
  messages: readonly Message[],
  config: RunConfig,
): AsyncGenerator<RunEvent, void, unknown> {
  const resume = config.resume;
  if (resume) assertResumable(resume);
  const runId = resume ? resume.state.runId : nextId("run");
  const mode = resume ? resume.state.mode : (config.mode ?? "stream");
  const maxSteps = config.maxSteps ?? 8;
  const vars = config.vars ?? {};
  const runStartedAt = Date.now();
  const surfaces = config.surfaces ?? new SurfaceLedger(foldSurfaces(resume ? [...messages, ...resume.messages] : messages));

  yield resume
    ? { type: "run-resumed", runId, mode, step: resume.state.step, phase: resume.state.phase }
    : { type: "run-start", runId, mode };

  // Mutable accumulators: `.push()`, not `[...arr, x]` — this loop runs once
  // per step of a potentially long tool-calling turn, and re-copying the
  // whole array every step is wasted work on a long thread. Neither array is
  // returned or exposed outside this generator (see the yields below), so
  // there is no reference-equality contract to preserve.
  const history: Message[] = [...messages];
  let totalUsage: Usage = resume ? { ...resume.state.usage } : {};
  let finishReason: FinishReason = "unknown";
  let step = resume?.state.step ?? 0;
  let attemptedSteps = resume?.state.attempted ?? 0;
  let previousResponseId: string | undefined = resume?.previousResponseId;
  const meteringSources: MeteringSource[] = [];
  const reportedModels = new Set<string>();

  try {
    // A step limit below one would end the turn with no model call and no answer, silently.
    if (!Number.isFinite(maxSteps) || maxSteps < 1) {
      throw new AgentError("invalid-request", `maxSteps must be a number of at least 1, not ${String(config.maxSteps)}.`, { provider: config.provider.id });
    }
    const guardLimit = repeatGuardLimit(config.repeatGuard);
    const guard = guardLimit ? new RepeatGuard(guardLimit, resume?.state.seen) : undefined;
    if (resume) config.stopWhen?.forEach((c, i) => c.memory?.set(resume.state.streaks[i] ?? 0));
    // ── context, built once per run ────────────────────────────────────────
    // Rebuilding per step would let skills flap in and out mid-turn and would
    // break the cacheable prompt prefix. Tool RESULTS extend history within the
    // loop; the instruction block stays fixed.
    const baseTools = config.tools.resolve(config.toolResolution);
    const context = await config.contextBuilder.build({
      messages: history,
      vars,
      forceSkillIds: config.forceSkillIds,
      baseTools: baseTools.map((t) => t.name),
      signal: config.signal,
    });

    yield { type: "context-built", trace: context.trace, system: context.system, toolNames: context.toolNames };

    // Skills may have unlocked tools beyond the base presets. `let`, not
    // `const`: a loadSkill outcome can unlock more mid-run (see below).
    let unlockedNames = resume?.toolNames ? [...resume.toolNames] : [...context.toolNames];
    let activeTools = config.tools.resolve({ ...config.toolResolution, allow: unlockedNames });
    let specs = config.tools.toSpecs(activeTools);

    const working: Message[] = [...context.messages];
    if (resume) {
      // History grows only after the context is built: a resumed run's instruction block is the original one.
      history.push(...resume.messages);
      working.push(...providerView(resume.messages));
    }

    // ── checkpoints ──────────────────────────────────────────────────────────
    let current: StepTools | undefined;
    const checkpoint = (phase: AgentLoopState["phase"]) => {
      if (!config.onCheckpoint) return;
      const tools = phase === "model" ? undefined : current;
      const state: AgentLoopState = {
        v: 0,
        runId,
        mode,
        step,
        attempted: attemptedSteps,
        usage: totalUsage,
        streaks: (config.stopWhen ?? []).map((c) => c.memory?.get() ?? 0),
        seen: guard?.seen ?? [],
        phase,
        ...(tools
          ? {
              stepFinish: tools.stepFinish,
              calls: tools.calls,
              results: tools.results.map(({ callId, name, output, failure, ms, unlockTools }) => ({
                callId, name, output, ...(failure ? { failure } : {}), ms, ...(unlockTools?.length ? { unlockTools } : {}),
              })),
              approved: [...tools.approved],
              ...(phase === "ask" && tools.asking ? { asking: tools.asking } : {}),
            }
          : {}),
      };
      try {
        // A JSON copy: the host stores it as it is, and later changes to the run never reach it.
        config.onCheckpoint(JSON.parse(JSON.stringify({
          state,
          messages: history.slice(messages.length),
          toolNames: unlockedNames,
          ...(previousResponseId ? { previousResponseId } : {}),
        })) as RunCheckpoint);
      } catch {
        // A checkpoint is the host's copy; failing to take one must not end the person's turn.
      }
    };

    // Resumed while tools ran or a card waited: that step's model call is done, start at its tools.
    let resumeTools = resume && resume.state.phase !== "model" ? resume.state : undefined;
    // Resumed while the model was asked: the step was announced and counted before the checkpoint.
    let announced = resume?.state.phase === "model";

    while (step < maxSteps) {
      if (config.signal?.aborted) throw new AgentError("cancelled", "Run was cancelled.");
      let calls: ToolCallRequest[];
      let stepFinish: FinishReason = "unknown";
      let run: StepTools;
      if (resumeTools) {
        stepFinish = resumeTools.stepFinish ?? "tool-calls";
        calls = resumeTools.calls ?? [];
        run = { stepFinish, calls, results: [...(resumeTools.results ?? [])], approved: new Set(resumeTools.approved ?? []) };
        resumeTools = undefined;
      } else {
        if (!announced) {
          yield { type: "step-start", step };
          attemptedSteps += 1;
        }
        announced = false;
        current = undefined;
        checkpoint("model");
        const stepStartedAt = Date.now();

        const request: NormalizedRequest = {
          model: config.model,
          system: context.system,
          messages: working,
          ...(specs.length ? { tools: specs } : {}),
          ...(config.providerTools ? { providerTools: config.providerTools } : {}),
          ...(config.toolChoice ? { toolChoice: config.toolChoice } : {}),
          ...(config.temperature != null ? { temperature: config.temperature } : {}),
          ...(config.topP != null ? { topP: config.topP } : {}),
          ...(config.maxOutputTokens != null ? { maxOutputTokens: config.maxOutputTokens } : {}),
          ...(config.stopSequences?.length ? { stopSequences: config.stopSequences } : {}),
          ...(config.responseFormat ? { responseFormat: config.responseFormat } : {}),
          ...(config.store != null ? { store: config.store } : {}),
          ...(config.metadata ? { metadata: config.metadata } : {}),
          ...(config.providerOptions ? { providerOptions: config.providerOptions } : {}),
          ...(config.reasoning ? { reasoning: config.reasoning } : {}),
          ...(config.useServerHistory && previousResponseId && config.provider.capabilities.serverSideHistory
            ? { previousResponseId }
            : {}),
        };

        // ── obtain this step's result ────────────────────────────────────────
        let parts: ContentPart[] = [];
        let stepUsage: Usage | undefined;
        let responseId: string | undefined;
        let reportedModel: string | undefined;
        let streamSnapshot: (() => GenerateResult) | undefined;

        try {
          if (mode === "stream" && config.provider.capabilities.streaming) {
            const collected = collectStream(config.provider.stream(request, { signal: config.signal }));
            streamSnapshot = collected.result;
            // Arguments still being written, per call. Parsed incrementally, and
            // forwarded only when the parse visibly changed: whitespace, a key's
            // characters or an unfinished number are not worth a re-render.
            const writing = new Map<string, { name: string; tool?: ToolDefinition; parser: PartialJsonParser; seen: number }>();
            for await (const event of collected.events()) {
              const signed = "signature" in event && event.signature ? { signature: event.signature } : {};
              if (event.type === "text-delta") yield { type: "text-delta", delta: event.delta, ...signed };
              else if (event.type === "reasoning-delta") yield { type: "reasoning-delta", delta: event.delta, ...signed };
              else if (event.type === "tool-call-start") {
                const tool = activeTools.find((t) => t.name === event.name);
                writing.set(event.callId, { name: event.name, tool, parser: new PartialJsonParser(), seen: 0 });
              } else if (event.type === "tool-call-delta") {
                const call = writing.get(event.callId);
                if (!call) continue;
                call.parser.push(event.argsDelta);
                if (call.parser.version === call.seen) continue;
                call.seen = call.parser.version;
                const partialInput = call.parser.snapshot();
                if (partialInput === undefined) continue;
                const partialCard = resolvePartialCard(call.tool, partialInput);
                const loading = resolveToolLoading(call.tool?.loading, partialInput);
                yield {
                  type: "tool-call-input-delta",
                  callId: event.callId,
                  name: call.name,
                  partialInput,
                  ...(partialCard ? { partialCard } : {}),
                  ...(loading ? { loading } : {}),
                };
              } else if (event.type === "error") throw toAgentError(event.error, config.provider.id);
            }
            const done = collected.result();
            parts = done.parts;
            stepFinish = done.finishReason;
            stepUsage = done.usage;
            responseId = done.responseId;
            reportedModel = done.modelId || undefined;
          } else if (mode === "background") {
            if (!config.provider.startJob || !config.provider.capabilities.backgroundJobs) {
              throw new AgentError(
                "not-supported",
                `Provider "${config.provider.id}" has no background mode. Use mode "stream" or "sync".`,
              );
            }
            const handle = await config.provider.startJob({ ...request, background: true }, { signal: config.signal });
            reportedModel = handle.model || undefined;
            responseId = handle.id;
            yield { type: "job-started", handle };

            // Polling, not streaming: the entire value of background mode is that it
            // survives a dropped connection, and a stream does not.
            const snapshot = await awaitJob(config.provider, handle, { signal: config.signal });
            yield { type: "job-status", handle, status: snapshot.status };

            if (snapshot.status === "cancelled") {
              throw new AgentError("cancelled", snapshot.error?.message ?? "Background job was cancelled.", {
                provider: config.provider.id,
              });
            }
            if (snapshot.status === "failed" || !snapshot.result) {
              throw new AgentError("unknown", snapshot.error?.message ?? `Background job ended as ${snapshot.status}.`, {
                provider: config.provider.id,
              });
            }
            parts = snapshot.result.parts;
            stepFinish = snapshot.result.finishReason;
            stepUsage = snapshot.result.usage;
            responseId = snapshot.result.responseId ?? responseId;
            reportedModel = snapshot.result.modelId || reportedModel;
            // Deltas never streamed, so surface the text as one block.
            const textParts = parts.filter((p) => p.type === "text");
            if (textParts.length) yield { type: "message", parts: textParts };
          } else {
            const result = await config.provider.generate(request, { signal: config.signal });
            parts = result.parts;
            stepFinish = result.finishReason;
            stepUsage = result.usage;
            responseId = result.responseId;
            reportedModel = result.modelId || undefined;
            const textParts = parts.filter((p) => p.type === "text");
            if (textParts.length) yield { type: "message", parts: textParts };
          }
        } catch (cause) {
          const error = toAgentError(cause, config.provider.id);
          const partial = streamSnapshot?.();
          stepUsage = partial?.usage ?? stepUsage ?? {};
          responseId = partial?.responseId ?? responseId;
          reportedModel = partial?.modelId || reportedModel;
          const source = usageSource(stepUsage);
          meteringSources.push(source);
          if (reportedModel) reportedModels.add(reportedModel);
          if (source !== "unavailable") {
            totalUsage = addUsage(totalUsage, stepUsage);
            yield { type: "usage", usage: stepUsage };
          }
          const finishedAt = Date.now();
          const record: MeteringRecord = {
            scope: "step",
            id: `${runId}:step:${step}`,
            runId,
            step,
            provider: config.provider.id,
            requestedModel: config.model,
            ...(reportedModel ? { reportedModel } : {}),
            mode,
            status: error.kind === "cancelled" ? "cancelled" : "failed",
            usage: stepUsage,
            source,
            startedAt: stepStartedAt,
            finishedAt,
            durationMs: finishedAt - stepStartedAt,
            ...(responseId ? { responseId } : {}),
            ...(config.meteringMetadata ? { metadata: config.meteringMetadata } : {}),
            error: { kind: error.kind, message: error.message },
          };
          await deliverMetering(config.meter, record);
          yield { type: "metering", record };
          throw error;
        }

        previousResponseId = responseId;
        if (stepUsage) {
          totalUsage = addUsage(totalUsage, stepUsage);
          yield { type: "usage", usage: stepUsage };
        }
        const source = usageSource(stepUsage ?? {});
        meteringSources.push(source);
        if (reportedModel) reportedModels.add(reportedModel);
        const finishedAt = Date.now();
        const record: MeteringRecord = {
          scope: "step",
          id: `${runId}:step:${step}`,
          runId,
          step,
          provider: config.provider.id,
          requestedModel: config.model,
          ...(reportedModel ? { reportedModel } : {}),
          mode,
          status: meteringStatus(stepFinish),
          usage: stepUsage ?? {},
          source,
          startedAt: stepStartedAt,
          finishedAt,
          durationMs: finishedAt - stepStartedAt,
          ...(responseId ? { responseId } : {}),
          finishReason: stepFinish,
          ...(config.meteringMetadata ? { metadata: config.meteringMetadata } : {}),
        };
        await deliverMetering(config.meter, record);
        yield { type: "metering", record };
        yield { type: "step-finish", step, finishReason: stepFinish, ...(stepUsage ? { usage: stepUsage } : {}) };

        const assistant = assistantMessage(parts);
        working.push(assistant);
        history.push(assistant);

        calls = parts
          .filter((p): p is Extract<ContentPart, { type: "tool-call" }> => p.type === "tool-call")
          .map((p) => ({ callId: p.callId, name: p.name, input: p.input }));

        if (!calls.length) {
          finishReason = stepFinish;
          // Is the answer finished? The host decides; a reminder is one more step, and never the last one.
          if (config.beforeFinish && step + 1 < maxSteps) {
            const sent = history.slice(messages.length).filter(isFinishNudge).length;
            if (sent < (config.maxFinishNudges ?? DEFAULT_MAX_FINISH_NUDGES)) {
              let decision: Awaited<ReturnType<BeforeFinish>>;
              try {
                decision = await config.beforeFinish({
                  runId,
                  step,
                  finishReason: stepFinish,
                  parts,
                  text: messageText(assistant),
                  messages: [...history],
                  nudges: sent,
                  signal: config.signal,
                });
              } catch {
                // A check that fails must not end the person's turn: the answer stands.
                decision = undefined;
              }
              if (decision && decision.action === "nudge" && typeof decision.message === "string" && decision.message.trim()) {
                const nudgeId = nextId("nudge");
                const createdAt = Date.now();
                const reminder: Message = {
                  id: nudgeId,
                  role: "user",
                  parts: [{ type: "text", text: decision.message }],
                  createdAt,
                  metadata: { superchat: FINISH_NUDGE_MARK },
                };
                working.push(reminder);
                history.push(reminder);
                yield { type: "finish-nudge", step, nudge: sent + 1, message: decision.message, ...(decision.reason ? { reason: decision.reason } : {}) };
                step += 1;
                continue;
              }
            }
          }
          break;
        }

        for (const call of calls) {
          const source = parts.find((p) => p.type === "tool-call" && p.callId === call.callId) as
            | Extract<ContentPart, { type: "tool-call" }>
            | undefined;
          const loading = resolveToolLoading(config.tools.get(call.name)?.loading, call.input);
          yield {
            type: "tool-call",
            callId: call.callId,
            name: call.name,
            input: call.input,
            ...(source?.repaired ? { repaired: true } : {}),
            ...(loading ? { loading } : {}),
            ...(source?.signature ? { signature: source.signature } : {}),
          };
        }

        run = { stepFinish, calls, results: [], approved: new Set() };
        // ── repeat guard ─────────────────────────────────────────────────────
        // In call order, before anything runs: a repeat is answered at once, like an unknown tool, and never asked
        // about. Unknown tools are not compared; they already get their own answer.
        if (guard) {
          for (const call of calls) {
            if (!activeTools.some((t) => t.name === call.name)) continue;
            const count = guard.check(call.name, call.input);
            if (!count) continue;
            const output = { error: repeatMessage(call.name) };
            run.results.push({ callId: call.callId, name: call.name, output, failure: "denied", ms: 0 });
            yield { type: "repeat-blocked", callId: call.callId, name: call.name, input: call.input, count };
            yield { type: "tool-result", callId: call.callId, name: call.name, output, failure: "denied", ms: 0 };
          }
        }
      }
      current = run;
      const settled = new Set(run.results.map((r) => r.callId));
      const pending = calls.filter((c) => !settled.has(c.callId));
      checkpoint("tools");

      // ── run tools ────────────────────────────────────────────────────────
      // Tool execution is a plain async call and cannot yield into this loop, so
      // it pushes into a channel that we drain CONCURRENTLY. Draining afterwards
      // would deadlock the human-in-the-loop path: the tool waits on the user,
      // the user waits to see the card, and the card waits on the tool.
      //
      // Results go through the same channel, in COMPLETION order: yielding them
      // after `await running` made every result in a step land together, when
      // the slowest tool finished. History below stays in CALL order.
      const channel = new EventChannel<RunEvent>();
      const running = executeToolCalls(pending, {
        tools: activeTools,
        vars,
        signal: config.signal,
        timeoutMs: config.toolTimeoutMs,
        surfaces,
        surfaceActionTools: surfaceActionTools(config.tools, config.toolResolution).map((t) => t.name),
        onCard: (card) => channel.push({ type: "card", card }),
        approved: run.approved,
        onApproved: (callId) => {
          run.approved.add(callId);
          checkpoint("tools");
        },
        onOutcome: (outcome) => {
          run.results.push(outcome);
          run.approved.delete(outcome.callId);
          checkpoint("tools");
          channel.push({
            type: "tool-result",
            callId: outcome.callId,
            name: outcome.name,
            output: outcome.output,
            ...(outcome.failure ? { failure: outcome.failure } : {}),
            ms: outcome.ms,
          });
        },
        onHostTool: config.onHostTool,
        requestCard: config.onUserDecision
          ? async (callId, spec: CardSpec) => {
              const card = makeCard(spec, callId);
              run.asking = callId;
              checkpoint("ask");
              channel.push({ type: "awaiting-user", callId, card });
              const action = await config.onUserDecision!(callId, card);
              run.asking = undefined;
              checkpoint("tools");
              channel.push({ type: "user-responded", callId, action });
              return action.type === "cancel" || action.type === "dismiss"
                ? { cancelled: true, reason: USER_DECLINED }
                : (action.value ?? { confirmed: true });
            }
          : undefined,
      }).finally(() => channel.close());

      for await (const event of channel) yield event;
      await running;
      // Call order, whatever settled when: results recorded before a checkpoint, blocked repeats and this run's.
      const byId = new Map(run.results.map((r) => [r.callId, r] as const));
      const outcomes: ToolCallOutcome[] = calls.flatMap((c) => byId.get(c.callId) ?? []);
      current = undefined;

      // Two versions of each tool result, deliberately:
      //   • the EVENT (already sent via `onOutcome`) carries the full output,
      //     card payload included, so the UI can render it and the host can
      //     persist it;
      //   • the message fed back to the provider has the card stripped. The
      //     model already read the surrounding data, and re-sending a chart
      //     spec on every subsequent step of the same turn is pure waste.
      // No events here: every card and every result already went out through
      // the channel. Re-yielding would double-count in any host recording the
      // stream.
      const providerParts: ContentPart[] = [];
      const persistedParts: ContentPart[] = [];
      for (const outcome of outcomes) {
        const base = {
          type: "tool-result" as const,
          callId: outcome.callId,
          name: outcome.name,
          ...(outcome.failure ? { failure: outcome.failure as never } : {}),
        };
        providerParts.push({ ...base, output: stripCardPayload(outcome.output) });
        persistedParts.push({ ...base, output: outcome.output });
      }

      const createdAt = Date.now();
      const toolId = nextId("tool");
      working.push({ id: toolId, role: "tool", parts: providerParts, createdAt });
      history.push({ id: toolId, role: "tool", parts: persistedParts, createdAt });

      // loadSkill's pull half: an outcome that unlocked tools re-resolves the
      // active set so the names it announced are callable from the NEXT step.
      // This does change the declared tool block mid-run — accepted: a cache
      // miss on the remaining steps beats advertising tools that 404.
      const unlocked = outcomes.flatMap((o) => o.unlockTools ?? []).filter((n) => !unlockedNames.includes(n));
      if (unlocked.length) {
        unlockedNames = [...unlockedNames, ...unlocked];
        activeTools = config.tools.resolve({ ...config.toolResolution, allow: unlockedNames });
        specs = config.tools.toSpecs(activeTools);
      }

      step += 1;
      finishReason = stepFinish;

      const stop = shouldStop(config.stopWhen, { step, finishReason: stepFinish, outcomes, usage: totalUsage });
      if (stop) {
        finishReason = "stop";
        break;
      }
    }

    // Hitting the cap with the model still wanting to act means the answer is
    // truncated. Saying so is better than presenting half a task as finished.
    if (step >= maxSteps && finishReason === "tool-calls") {
      yield {
        type: "message",
        parts: [
          {
            type: "text",
            text: `\n\n_(Reached the ${maxSteps}-step limit while still working — this may be incomplete. Ask me to continue.)_`,
          },
        ],
      };
    }

    const finishedAt = Date.now();
    const record: MeteringRecord = {
      scope: "run",
      id: `${runId}:run`,
      runId,
      provider: config.provider.id,
      requestedModel: config.model,
      mode,
      status: meteringStatus(finishReason),
      usage: totalUsage,
      source: combineMeteringSources(meteringSources),
      startedAt: runStartedAt,
      finishedAt,
      durationMs: finishedAt - runStartedAt,
      steps: attemptedSteps,
      finishReason,
      ...(reportedModels.size ? { reportedModels: [...reportedModels] } : {}),
      ...(config.meteringMetadata ? { metadata: config.meteringMetadata } : {}),
    };
    await deliverMetering(config.meter, record);
    yield { type: "metering", record };
    yield { type: "run-finish", runId, finishReason, usage: totalUsage, steps: attemptedSteps };
  } catch (e) {
    const error = toAgentError(e, config.provider.id);
    yield { type: "error", error, recoverable: false };
    const terminalReason: FinishReason = error.kind === "cancelled" ? "cancelled" : "error";
    const finishedAt = Date.now();
    const record: MeteringRecord = {
      scope: "run",
      id: `${runId}:run`,
      runId,
      provider: config.provider.id,
      requestedModel: config.model,
      mode,
      status: error.kind === "cancelled" ? "cancelled" : "failed",
      usage: totalUsage,
      source: combineMeteringSources(meteringSources),
      startedAt: runStartedAt,
      finishedAt,
      durationMs: finishedAt - runStartedAt,
      steps: attemptedSteps,
      finishReason: terminalReason,
      ...(reportedModels.size ? { reportedModels: [...reportedModels] } : {}),
      ...(config.meteringMetadata ? { metadata: config.meteringMetadata } : {}),
      error: { kind: error.kind, message: error.message },
    };
    await deliverMetering(config.meter, record);
    yield { type: "metering", record };
    yield { type: "run-finish", runId, finishReason: terminalReason, usage: totalUsage, steps: attemptedSteps };
  }
}

/**
 * Tee a provider stream: forward deltas for live rendering while accumulating
 * the parts that become the assistant message.
 *
 * Necessary because the loop needs BOTH — the UI wants tokens as they arrive,
 * and the next step needs a complete, well-formed message.
 */
function collectStream(stream: AsyncIterable<StreamEvent>) {
  const parts: ContentPart[] = [];
  let finishReason: FinishReason = "unknown";
  let usage: Usage | undefined;
  let responseId: string | undefined;
  let modelId = "";

  async function* events(): AsyncGenerator<StreamEvent> {
    for await (const event of stream) {
      switch (event.type) {
        case "start":
          responseId = event.responseId;
          modelId = event.modelId;
          break;
        case "text-delta": {
          const last = parts[parts.length - 1];
          // A signed piece starts its own part: Gemini rejects (or degrades on)
          // a signature moved onto text it was not issued for.
          if (event.signature) parts.push({ type: "text", text: event.delta, signature: event.signature });
          // Likewise an unsigned piece never joins a signed part: the signature would cover text it was not issued for.
          else if (last?.type === "text" && !last.signature) last.text += event.delta;
          else parts.push({ type: "text", text: event.delta });
          break;
        }
        case "reasoning-delta": {
          const last = parts[parts.length - 1];
          if (last?.type === "reasoning") {
            last.text += event.delta;
            // Anthropic's replay token (signature_delta) arrives at the END of
            // a thinking block — stamp it onto the accumulated part, or replay
            // never works in stream mode.
            if (event.signature) last.signature = event.signature;
          } else {
            parts.push({ type: "reasoning", text: event.delta, ...(event.signature ? { signature: event.signature } : {}) });
          }
          break;
        }
        case "tool-call-end":
          parts.push({
            type: "tool-call",
            callId: event.callId,
            name: event.name,
            input: event.input,
            status: "pending",
            ...(event.repaired ? { repaired: true } : {}),
            ...(event.signature ? { signature: event.signature } : {}),
          });
          break;
        case "usage":
          usage = event.usage;
          break;
        case "finish":
          finishReason = event.finishReason;
          if (event.usage) usage = event.usage;
          if (event.responseId) responseId = event.responseId;
          break;
        default:
          break;
      }
      yield event;
    }
  }

  return {
    events,
    result: (): GenerateResult => ({
      parts,
      finishReason,
      usage: usage ?? {},
      modelId,
      ...(responseId ? { responseId } : {}),
    }),
  };
}

function addUsage(a: Usage, b: Usage): Usage {
  const add = (x?: number, y?: number) => (x == null && y == null ? undefined : (x ?? 0) + (y ?? 0));
  return {
    inputTokens: add(a.inputTokens, b.inputTokens),
    outputTokens: add(a.outputTokens, b.outputTokens),
    totalTokens: add(a.totalTokens, b.totalTokens),
    cachedInputTokens: add(a.cachedInputTokens, b.cachedInputTokens),
    reasoningTokens: add(a.reasoningTokens, b.reasoningTokens),
  };
}

function meteringStatus(reason: FinishReason): "completed" | "failed" | "cancelled" {
  if (reason === "cancelled") return "cancelled";
  if (reason === "error") return "failed";
  return "completed";
}
