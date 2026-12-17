// Asking the host whether an answer is finished, before the run accepts it.
//
// A model can stop early: it asks which file to read, reads one of fifteen and writes as if it had read all, or
// states something it never looked up. The prompt asks it not to; this is the part that does not rely on being
// asked. `RunConfig.beforeFinish` is called each time the model ends a step without calling a tool, and may send
// it back with one short reminder. The hook only DECIDES; what counts as unfinished is the host's, and the kit
// puts no wording of its own into the conversation. It never rewrites an answer and never marks one as verified.

import type { ContentPart, FinishReason, Message } from "../content/types.js";

/** What `beforeFinish` is told. */
export type BeforeFinishContext = {
  runId: string;
  /** The step that just ended (0-based). */
  step: number;
  /** Why the model stopped: normally `"stop"`; `"length"` and the like are passed on so the host can decide. */
  finishReason: FinishReason;
  /** The assistant message the step produced. */
  parts: readonly ContentPart[];
  /** Its text, joined. */
  text: string;
  /** The conversation so far: the run's input plus everything the run added, nudges included. A copy. */
  messages: readonly Message[];
  /** Reminders already sent in this run (counted again from the messages when a run is resumed). */
  nudges: number;
  signal?: AbortSignal;
};

/** What `beforeFinish` answers. Returning nothing, or `{ action: "accept" }`, ends the run as it would have ended. */
export type BeforeFinishDecision =
  | { action: "accept" }
  /** Send the model back with `message`, as a user message, for another step. `reason` is for logs and inspectors. */
  | { action: "nudge"; message: string; reason?: string };

export type BeforeFinish = (context: BeforeFinishContext) => BeforeFinishDecision | void | undefined | Promise<BeforeFinishDecision | void | undefined>;

/** `metadata.superchat` of a message a nudge added. */
export const FINISH_NUDGE_MARK = "finish-nudge";

/** At most this many reminders a run, when `maxFinishNudges` is not set: a valve, not a goal. */
export const DEFAULT_MAX_FINISH_NUDGES = 3;

export const isFinishNudge = (m: Message): boolean => (m.metadata as { superchat?: unknown } | undefined)?.superchat === FINISH_NUDGE_MARK;
