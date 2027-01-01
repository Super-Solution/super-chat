// The thread as refs, for a screen you draw yourself: each composable is one of super-chat-web's state functions.

import { onScopeDispose, shallowRef, type ShallowRef } from "vue";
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

/** Follow one of super-chat-web's state functions as a ref, until the component is gone. */
export function useReadable<T>(source: Readable<T>): Readonly<ShallowRef<T>> {
  const value = shallowRef(source.get()) as ShallowRef<T>;
  // Nothing to follow while the page is drawn on a server.
  if (typeof window !== "undefined") onScopeDispose(source.subscribe(() => (value.value = source.get())));
  return value;
}

/** The messages, the status, and what to do with them. */
export const useThread = (client: AgentClient): Readonly<ShallowRef<ThreadValue>> => useReadable(threadState(client));

/** The words of the turn in flight. */
export const useStreamingText = (client: AgentClient): Readonly<ShallowRef<string>> => useReadable(streamingTextState(client));

/** The cards of the conversation. */
export const useCards = (client: AgentClient): Readonly<ShallowRef<Card[]>> => useReadable(cardsState(client));

/** Tool calls whose arguments are still streaming. */
export const usePartialTools = (client: AgentClient): Readonly<ShallowRef<Record<string, PartialToolCall>>> => useReadable(partialToolsState(client));

/** The card the run is waiting on, and the answer to it. */
export const useCardAction = (client: AgentClient): Readonly<ShallowRef<CardActionValue>> => useReadable(cardActionState(client));

/** One message's place among its other versions. */
export const useBranches = (client: AgentClient, messageId: string): Readonly<ShallowRef<BranchValue>> => useReadable(branchState(client, messageId));

/** What is staged for the next send. */
export const useAttachments = (client: AgentClient): Readonly<ShallowRef<AttachmentsValue>> => useReadable(attachmentsState(client));

/** Whether this is a temporary chat, and the switch. */
export const useTemporaryChat = (client: AgentClient): Readonly<ShallowRef<TemporaryChatValue>> => useReadable(temporaryChatState(client));

/** One interface the agent composed. */
export const useSurface = (client: AgentClient, surfaceId: string): Readonly<ShallowRef<SurfaceValue>> => useReadable(surfaceState(client, surfaceId));

/** Every interface on the active branch. */
export const useSurfaces = (client: AgentClient): Readonly<ShallowRef<SurfaceSpec[]>> => useReadable(surfacesState(client));

/** What went into the last request. */
export const useContextTrace = (client: AgentClient): Readonly<ShallowRef<ContextTrace | undefined>> => useReadable(contextTraceState(client));

/** The registered skills, and the ones the last run loaded. */
export const useSkills = (client: AgentClient): Readonly<ShallowRef<SkillsValue>> => useReadable(skillsState(client));

/** The registered tools, and the ones the model was given. */
export const useTools = (client: AgentClient): Readonly<ShallowRef<ToolsValue>> => useReadable(toolsState(client));

/** Background jobs. */
export const useJobs = (client: AgentClient): Readonly<ShallowRef<ThreadState["jobs"]>> => useReadable(jobsState(client));

/** The saved conversations. */
export const useThreadList = (client: AgentClient): Readonly<ShallowRef<ThreadListValue>> => useReadable(threadListState(client));

/** A composer's rules for a field you draw yourself. */
export const useComposer = (client: AgentClient, options?: ComposerStateOptions): Readonly<ShallowRef<ComposerValue>> => useReadable(composerState(client, options));

/** The turn in flight. Pass `pick` for one part of it, so a token does not wake you. */
export const useRun = <T = RunState>(client: AgentClient, pick?: (run: RunState) => T, equal?: (a: T, b: T) => boolean): Readonly<ShallowRef<T>> => useReadable(runState(client, pick, equal));

/** An action behind a button of yours: `run`, `state`, `available`. */
export const useAction = <I = Record<string, unknown>>(client: AgentClient, action: Pick<ActionDefinition<I>, "name">, options?: { label?: string }): Readonly<ShallowRef<ActionValue<I>>> =>
  useReadable(actionState<I>(client, action, options));
