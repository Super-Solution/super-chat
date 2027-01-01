import type { Readable } from "svelte/store";
import type { AgentClient, ThreadState } from "@supersolutions/super-chat-client";
import type { Card, ContextTrace, PartialToolCall, RunState, SurfaceSpec, ActionDefinition } from "@supersolutions/super-harness-core";
import type { ActionValue, AttachmentsValue, BranchValue, CardActionValue, ComposerStateOptions, ComposerValue, Readable as Source, SkillsValue, SurfaceValue, TemporaryChatValue, ThreadListValue, ThreadValue, ToolsValue } from "@supersolutions/super-chat-web";

export { appState, select } from "@supersolutions/super-chat-web";
export type { ActionValue, AttachmentsValue, BranchValue, CardActionValue, ComposerStateOptions, ComposerValue, SkillsValue, SurfaceValue, TemporaryChatValue, ThreadListValue, ThreadValue, ToolsValue } from "@supersolutions/super-chat-web";

/** Follow one of super-chat-web's state functions as a store. */
export declare function fromReadable<T>(source: Source<T>): Readable<T>;
/** The messages, the status, and what to do with them. */
export declare function threadState(client: AgentClient): Readable<ThreadValue>;
/** The words of the turn in flight. */
export declare function streamingTextState(client: AgentClient): Readable<string>;
/** The cards of the conversation. */
export declare function cardsState(client: AgentClient): Readable<Card[]>;
/** Tool calls whose arguments are still streaming. */
export declare function partialToolsState(client: AgentClient): Readable<Record<string, PartialToolCall>>;
/** The card the run is waiting on, and the answer to it. */
export declare function cardActionState(client: AgentClient): Readable<CardActionValue>;
/** One message's place among its other versions. */
export declare function branchState(client: AgentClient, messageId: string): Readable<BranchValue>;
/** What is staged for the next send. */
export declare function attachmentsState(client: AgentClient): Readable<AttachmentsValue>;
/** Whether this is a temporary chat, and the switch. */
export declare function temporaryChatState(client: AgentClient): Readable<TemporaryChatValue>;
/** One interface the agent composed. */
export declare function surfaceState(client: AgentClient, surfaceId: string): Readable<SurfaceValue>;
/** Every interface on the active branch. */
export declare function surfacesState(client: AgentClient): Readable<SurfaceSpec[]>;
/** What went into the last request. */
export declare function contextTraceState(client: AgentClient): Readable<ContextTrace | undefined>;
/** The registered skills, and the ones the last run loaded. */
export declare function skillsState(client: AgentClient): Readable<SkillsValue>;
/** The registered tools, and the ones the model was given. */
export declare function toolsState(client: AgentClient): Readable<ToolsValue>;
/** Background jobs. */
export declare function jobsState(client: AgentClient): Readable<ThreadState["jobs"]>;
/** The saved conversations. */
export declare function threadListState(client: AgentClient): Readable<ThreadListValue>;
/** A composer's rules for a field you draw yourself. */
export declare function composerState(client: AgentClient, options?: ComposerStateOptions): Readable<ComposerValue>;
/** The turn in flight. Pass `pick` for one part of it. */
export declare function runState<T = RunState>(client: AgentClient, pick?: (run: RunState) => T, equal?: (a: T, b: T) => boolean): Readable<T>;
/** An action behind a button of yours. */
export declare function actionState<I = Record<string, unknown>>(client: AgentClient, action: Pick<ActionDefinition<I>, "name">, options?: { label?: string }): Readable<ActionValue<I>>;
