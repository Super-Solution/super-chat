// A run's meter, and tools that wrap up when it says the run has used its room.
//
// The hard stops of a run (a cost cap, a deadline) are enforced where the money is counted, and they cut. A long run
// does better to be asked to finish first: once it has spent most of its room, its tools stop executing and say
// "answer now", so the model writes the answer it can already give and names what it did not cover.
//
// Three small pieces, each usable alone:
//   createRunMeter(limits)          counts time, tokens, steps and tool calls, and names the first limit reached
//   withUsageMeter(provider, meter) feeds it from the model calls of a provider (any host, `AgentClient` included)
//   wrapUpTools(tools, meter, opts) the tools, refused once a limit is reached, except a few the host lets finish
//
// What the limits are, how big, and the words of the note are the host's: the defaults here only make it work.

import { wrapProvider } from "../providers/wrap.js";
import type { CallOptions, NormalizedRequest, Provider, StreamEvent } from "../providers/types.js";
import type { Usage } from "../content/types.js";
import type { ToolDefinition, ToolExecutionContext, ToolResult } from "../tools/types.js";

export type MeterSnapshot = {
  /** Milliseconds since the meter was made. */
  ms: number;
  /** Tokens reported by the provider (total, or input plus output). */
  tokens: number;
  /** Model calls made. */
  steps: number;
  /** Tool calls that were let through. */
  toolCalls: number;
};

export type RunMeterOptions = {
  maxMs?: number;
  maxTokens?: number;
  maxSteps?: number;
  maxToolCalls?: number;
  /** Limits of your own: a name and a rule over the snapshot. `reached()` returns the name of the first that holds. */
  limits?: Readonly<Record<string, (snapshot: MeterSnapshot) => boolean>>;
  /** The clock, for tests. */
  now?: () => number;
};

export type RunMeter = {
  snapshot(): MeterSnapshot;
  /** The reason of the first limit reached (`"time"`, `"tokens"`, `"steps"`, `"tool-calls"` or a name from `limits`), or `null`. Once reached it stays reached. */
  reached(): string | null;
  addUsage(usage: Usage | undefined): void;
  addStep(): void;
  addToolCall(): void;
};

function check(name: string, value: number | undefined): void {
  if (value !== undefined && (!Number.isFinite(value) || value <= 0)) throw new RangeError(`${name} must be a number above 0, not ${String(value)}.`);
}

/** The number of tokens a usage report stands for. */
export function usageTokens(usage: Usage | undefined): number {
  if (!usage) return 0;
  const n = usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** A meter for ONE run: make a new one per run. */
export function createRunMeter(options: RunMeterOptions = {}): RunMeter {
  check("maxMs", options.maxMs);
  check("maxTokens", options.maxTokens);
  check("maxSteps", options.maxSteps);
  check("maxToolCalls", options.maxToolCalls);
  const now = options.now ?? Date.now;
  const started = now();
  let tokens = 0;
  let steps = 0;
  let toolCalls = 0;
  let latched: string | null = null;
  const snapshot = (): MeterSnapshot => ({ ms: now() - started, tokens, steps, toolCalls });
  return {
    snapshot,
    reached() {
      if (latched) return latched;
      const s = snapshot();
      if (options.maxMs !== undefined && s.ms >= options.maxMs) latched = "time";
      else if (options.maxTokens !== undefined && s.tokens >= options.maxTokens) latched = "tokens";
      else if (options.maxSteps !== undefined && s.steps >= options.maxSteps) latched = "steps";
      else if (options.maxToolCalls !== undefined && s.toolCalls >= options.maxToolCalls) latched = "tool-calls";
      else if (options.limits) {
        for (const [name, rule] of Object.entries(options.limits)) {
          let hit = false;
          try {
            hit = rule(s);
          } catch {
            /* a rule that throws does not stop the run */
          }
          if (hit) {
            latched = name;
            break;
          }
        }
      }
      return latched;
    },
    addUsage: (usage) => void (tokens += usageTokens(usage)),
    addStep: () => void steps++,
    addToolCall: () => void toolCalls++,
  };
}

/**
 * A provider that reports every model call to `meter`: one step, and the tokens the call used (the last usage the
 * provider reported for it, also when the stream broke after it). Feed a meter this way or with `addUsage`, not both.
 */
export function withUsageMeter(provider: Provider, meter: Pick<RunMeter, "addUsage" | "addStep">): Provider {
  return wrapProvider(provider, {
    async *stream(next, request: NormalizedRequest, options?: CallOptions) {
      meter.addStep();
      let usage: Usage | undefined;
      try {
        for await (const event of next(request, options)) {
          const e: StreamEvent = event;
          if (e.type === "usage") usage = e.usage;
          else if (e.type === "finish" && e.usage) usage = e.usage;
          yield e;
        }
      } finally {
        meter.addUsage(usage);
      }
    },
    async generate(next, request, options) {
      meter.addStep();
      const result = await next(request, options);
      meter.addUsage(result.usage);
      return result;
    },
  });
}

export const DEFAULT_WRAP_UP_NOTE =
  "This run has used most of the room it is allowed. Do not call any more tools. Answer now with what you already have: give the complete answer you can, then say plainly which part you did not get to and offer to continue it.";
export const DEFAULT_FINISHING_NOTE =
  "The room for this run is spent and this call was one of the few still allowed: answer now, say what it did and what you did not get to.";

export type WrapUpOptions = {
  /** What the model reads in place of a refused call's result. A function gets the reason (`"time"`, …). Default `DEFAULT_WRAP_UP_NOTE`. */
  note?: string | ((reason: string) => string);
  /**
   * Tools that still run after a limit is reached, such as one that saves the work so far. Names, or a test over
   * the tool. `allowCalls` calls in all are let through (default 2); then they are refused like the rest.
   */
  allow?: Iterable<string> | ((tool: ToolDefinition) => boolean);
  allowCalls?: number;
  /** Added to the output of a call let through after the limit. A string result is left as it is. Default `DEFAULT_FINISHING_NOTE`. */
  allowedNote?: string;
  /** Called once, at the first call a limit refuses. */
  onWrapUp?: (info: { reason: string; tool: string; callId: string; snapshot: MeterSnapshot }) => void;
};

/**
 * The tools of a run, each refused once `meter` says a limit is reached: the call does not run, and its result is
 * `{ budgetReached: true, reason, note }`, an ordinary result (not a failure, so a `consecutiveFailures` stop does
 * not count it). Calls that run are counted on the meter (`toolCalls`). A tool with no `execute` (a browser-side
 * one) is left as it is.
 */
export function wrapUpTools(tools: readonly ToolDefinition[], meter: RunMeter, options: WrapUpOptions = {}): ToolDefinition[] {
  const allowTest = typeof options.allow === "function" ? options.allow : (() => {
    const names = new Set(options.allow ?? []);
    return (tool: ToolDefinition) => names.has(tool.name);
  })();
  const noteFor = (reason: string) => (typeof options.note === "function" ? options.note(reason) : (options.note ?? DEFAULT_WRAP_UP_NOTE));
  let allowedLeft = options.allowCalls ?? 2;
  let announced = false;
  return tools.map((tool) => {
    const run = tool.execute?.bind(tool);
    if (!run) return tool;
    return {
      ...tool,
      async execute(input: unknown, ctx: ToolExecutionContext) {
        const reason = meter.reached();
        let afterLimit = false;
        if (reason) {
          if (!allowTest(tool) || allowedLeft <= 0) {
            if (!announced) {
              announced = true;
              try {
                options.onWrapUp?.({ reason, tool: tool.name, callId: ctx.callId, snapshot: meter.snapshot() });
              } catch {
                /* a logger must not change what the run sees */
              }
            }
            return { output: { budgetReached: true, reason, note: noteFor(reason) } } satisfies ToolResult;
          }
          allowedLeft--;
          afterLimit = true;
        }
        meter.addToolCall();
        const result = await run(input, ctx);
        if (!afterLimit) return result;
        const note = options.allowedNote ?? DEFAULT_FINISHING_NOTE;
        const isResult = typeof result === "object" && result !== null && "output" in result;
        const out = isResult ? (result as ToolResult).output : result;
        if (typeof out !== "object" || out === null || Array.isArray(out)) return result;
        const noted = { ...(out as Record<string, unknown>), budgetNote: note };
        return isResult ? { ...(result as ToolResult), output: noted } : noted;
      },
    } as ToolDefinition;
  });
}
