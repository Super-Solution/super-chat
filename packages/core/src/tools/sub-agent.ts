// A sub-agent as a tool: the model hands one task to a second run with its own instructions, model and tools, and
// reads only its answer. The point is a clean context: what the sub-agent reads along the way (long files, many
// search results) never enters the caller's history.
//
// One level only, and one task per call. This is not orchestration: no roles, no shared memory, no handoffs.

import { AgentError } from "../errors.js";
import type { Message } from "../content/types.js";
import type { Card, CardAction } from "../cards/types.js";
import { runAgent, type RunConfig } from "../runtime/run.js";
import { initialRunState, reduceRunEvent, type RunEvent } from "../runtime/events.js";
import type { ToolDefinition, ToolExecutionContext, ToolSide } from "./types.js";

/** A `runAgent` config without what comes from the calling run. */
export type SubAgentConfig = Omit<RunConfig, "signal" | "resume" | "onCheckpoint" | "onUserDecision" | "surfaces">;

export type SubAgentOptions = {
  name: string;
  /** What the calling model reads to decide when to hand a task over. */
  description: string;
  /**
   * The sub-agent's model, instructions and tools, built for each task. Its `vars` are added to the caller's, so a
   * tool inside still runs as the same person. Give it the fewest tools the job needs.
   */
  config: (ctx: ToolExecutionContext) => SubAgentConfig | Promise<SubAgentConfig>;
  /** Steps one task may take, when `config` sets none. Default 8. */
  maxSteps?: number;
  /** Characters of the answer handed back; the rest is cut, and said to be. Default 20000. */
  maxAnswerChars?: number;
  /** As for any tool: `"confirm"` asks the person before the sub-agent starts. Default `"read"`. */
  side?: ToolSide;
  /** Every event of the sub-agent's run, for logs, inspectors and metering views. */
  onEvent?: (event: RunEvent, ctx: ToolExecutionContext) => void;
};

/** Set in the sub-agent's `vars`, so one cannot start another however its tools were put together. */
const INSIDE = "superchat.subAgent";

/**
 * ```ts
 * const research = createSubAgentTool({
 *   name: "research",
 *   description: "Read sources and report what they say about one question.",
 *   config: () => ({ provider, model, contextBuilder, tools, toolResolution: { presets: ["observer"] } }),
 * });
 * ```
 *
 * The model calls it with `{ task }` and reads `{ answer }`. A tool inside that needs approval asks through the
 * calling run; where that run cannot ask, neither can the sub-agent. Stopping the caller stops it. `toolTimeoutMs`
 * on the caller covers the whole task, waits for the person included.
 */
export function createSubAgentTool(options: SubAgentOptions): ToolDefinition {
  const maxAnswerChars = options.maxAnswerChars ?? 20_000;
  return {
    name: options.name,
    description: options.description,
    side: options.side ?? "read",
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: {
        task: { type: "string", description: "The whole task. The sub-agent sees none of this conversation, so say what it needs to know and what to report." },
      },
      additionalProperties: false,
    },
    async execute(input, ctx) {
      if (ctx.vars[INSIDE]) return { output: { error: "A sub-agent cannot start another sub-agent." }, failure: "denied" as const };
      const task = (input as { task?: unknown } | null)?.task;
      if (typeof task !== "string" || !task.trim()) return { output: { error: "`task` is required." }, failure: "invalid-input" as const };

      const config = await options.config(ctx);
      const messages: Message[] = [{ id: `sub_${ctx.callId}`, role: "user", parts: [{ type: "text", text: task }], createdAt: Date.now() }];
      const ask = ctx.requestCard;
      let state = initialRunState("", config.mode ?? "stream");
      for await (const event of runAgent(messages, {
        ...config,
        maxSteps: config.maxSteps ?? options.maxSteps ?? 8,
        vars: { ...ctx.vars, ...config.vars, [INSIDE]: true },
        signal: ctx.signal,
        ...(ask ? { onUserDecision: (callId: string, card: Card) => decide(ask, callId, card) } : {}),
      })) {
        state = reduceRunEvent(state, event);
        options.onEvent?.(event, ctx);
      }

      if (state.status === "error" || state.finishReason === "cancelled") {
        const why = state.finishReason === "cancelled" ? "it was stopped" : (state.error instanceof AgentError ? state.error.message : "it failed");
        return { output: { error: `The sub-agent did not finish: ${why}.` }, failure: "execution-error" as const };
      }
      // Only what it said after its last tool call: what it said on the way there is its working, not its report.
      const last = state.parts.map((p) => p.type).lastIndexOf("tool-result");
      const text = state.parts.slice(last + 1).flatMap((p) => (p.type === "text" ? [p.text] : [])).join("").trim();
      const cut = text.length > maxAnswerChars;
      return { output: { answer: cut ? text.slice(0, maxAnswerChars) : text, ...(cut ? { truncated: true } : {}), steps: state.steps } };
    },
  };
}

/** The sub-agent's card, asked through the calling run, whose answer comes back as the value alone. */
async function decide(ask: NonNullable<ToolExecutionContext["requestCard"]>, callId: string, card: Card): Promise<CardAction> {
  const value = (await ask(card.spec)) as { cancelled?: unknown } | undefined;
  const at = Date.now();
  const kind = (card.spec as { kind?: string }).kind ?? "confirm";
  return value?.cancelled === true
    ? { cardId: card.id, callId, kind, type: "cancel", at }
    : { cardId: card.id, callId, kind, type: "submit", value, at };
}
