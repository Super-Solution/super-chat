// The thread as signals, for a screen you draw yourself: each is one of super-chat-web's state functions.

import { createSignal, onCleanup } from "solid-js";
import type { AgentClient, ThreadState } from "@supersolutions/super-chat-client";
import { type Card, type ContextTrace, type PartialToolCall, type RunState, type SurfaceSpec, type ActionDefinition } from "@supersolutions/super-harness-core";
import {
  threadState,
  streamingTextState,
  cardsState,
  partialToolsState,
  cardActionState,
  branchState,
  attachmentsState,
  temporaryChatState,
  surfaceState,
  surfacesState,
  contextTraceState,
  skillsState,
  toolsState,
  jobsState,
  threadListState,
  composerState,
  runState,
  actionState,
  type ActionValue, type AttachmentsValue, type BranchValue, type CardActionValue, type ComposerStateOptions, type ComposerValue, type Readable, type SkillsValue, type SurfaceValue, type TemporaryChatValue, type ThreadListValue, type ThreadValue, type ToolsValue,
} from "@supersolutions/super-chat-web";

export { appState, select } from "@supersolutions/super-chat-web";
export type { ActionValue, AttachmentsValue, BranchValue, CardActionValue, ComposerStateOptions, ComposerValue, Readable, SkillsValue, SurfaceValue, TemporaryChatValue, ThreadListValue, ThreadValue, ToolsValue } from "@supersolutions/super-chat-web";

/** Follow one of super-chat-web's state functions as a signal, until the owner is gone. */
export function fromReadable<T>(source: Readable<T>): () => T {
  const [value, setValue] = createSignal<T>(source.get() as never, { ownedWrite: true });
  // Nothing to follow while the page is drawn on a server.
  if (typeof window !== "undefined") onCleanup(source.subscribe(() => void setValue(() => source.get())));
  return value;
}

/** The messages, the status, and what to do with them. */
export const useThread = (client: AgentClient): (() => ThreadValue) => fromReadable(threadState(client));

/** The words of the turn in flight. */
export const useStreamingText = (client: AgentClient): (() => string) => fromReadable(streamingTextState(client));

/** The cards of the conversation. */
export const useCards = (client: AgentClient): (() => Card[]) => fromReadable(cardsState(client));

/** Tool calls whose arguments are still streaming. */
export const usePartialTools = (client: AgentClient): (() => Record<string, PartialToolCall>) => fromReadable(partialToolsState(client));

/** The card the run is waiting on, and the answer to it. */
export const useCardAction = (client: AgentClient): (() => CardActionValue) => fromReadable(cardActionState(client));

/** One message's place among its other versions. */
export const useBranches = (client: AgentClient, messageId: string): (() => BranchValue) => fromReadable(branchState(client, messageId));

/** What is staged for the next send. */
export const useAttachments = (client: AgentClient): (() => AttachmentsValue) => fromReadable(attachmentsState(client));

/** Whether this is a temporary chat, and the switch. */
export const useTemporaryChat = (client: AgentClient): (() => TemporaryChatValue) => fromReadable(temporaryChatState(client));

/** One interface the agent composed. */
export const useSurface = (client: AgentClient, surfaceId: string): (() => SurfaceValue) => fromReadable(surfaceState(client, surfaceId));

/** Every interface on the active branch. */
export const useSurfaces = (client: AgentClient): (() => SurfaceSpec[]) => fromReadable(surfacesState(client));

/** What went into the last request. */
export const useContextTrace = (client: AgentClient): (() => ContextTrace | undefined) => fromReadable(contextTraceState(client));

/** The registered skills, and the ones the last run loaded. */
export const useSkills = (client: AgentClient): (() => SkillsValue) => fromReadable(skillsState(client));

/** The registered tools, and the ones the model was given. */
export const useTools = (client: AgentClient): (() => ToolsValue) => fromReadable(toolsState(client));

/** Background jobs. */
export const useJobs = (client: AgentClient): (() => ThreadState["jobs"]) => fromReadable(jobsState(client));

/** The saved conversations. */
export const useThreadList = (client: AgentClient): (() => ThreadListValue) => fromReadable(threadListState(client));

/** A composer's rules for a field you draw yourself. */
export const useComposer = (client: AgentClient, options?: ComposerStateOptions): (() => ComposerValue) => fromReadable(composerState(client, options));

/** The turn in flight. Pass `pick` for one part of it, so a token does not wake you. */
export const useRun = <T = RunState>(client: AgentClient, pick?: (run: RunState) => T, equal?: (a: T, b: T) => boolean): (() => T) => fromReadable(runState(client, pick, equal));

/** An action behind a button of yours: `run`, `state`, `available`. */
export const useAction = <I = Record<string, unknown>>(client: AgentClient, action: Pick<ActionDefinition<I>, "name">, options?: { label?: string }): (() => ActionValue<I>) =>
  fromReadable(actionState<I>(client, action, options));
