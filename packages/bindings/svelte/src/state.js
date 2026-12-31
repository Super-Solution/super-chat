// The thread as stores, for a screen you draw yourself: each is one of super-chat-web's state functions.

import { readable } from "svelte/store";
import * as web from "@supersolutions/super-chat-web";

export { appState, select } from "@supersolutions/super-chat-web";

/**
 * Follow one of super-chat-web's state functions as a store.
 *
 * @template T
 * @param {import("@supersolutions/super-chat-web").Readable<T>} source
 * @returns {import("svelte/store").Readable<T>}
 */
export function fromReadable(source) {
  return readable(source.get(), (set) => {
    set(source.get());
    return source.subscribe(() => set(source.get()));
  });
}

/** @type {typeof import("./state.js").threadState} */
export const threadState = (client) => fromReadable(web.threadState(client));

/** @type {typeof import("./state.js").streamingTextState} */
export const streamingTextState = (client) => fromReadable(web.streamingTextState(client));

/** @type {typeof import("./state.js").cardsState} */
export const cardsState = (client) => fromReadable(web.cardsState(client));

/** @type {typeof import("./state.js").partialToolsState} */
export const partialToolsState = (client) => fromReadable(web.partialToolsState(client));

/** @type {typeof import("./state.js").cardActionState} */
export const cardActionState = (client) => fromReadable(web.cardActionState(client));

/** @type {typeof import("./state.js").branchState} */
export const branchState = (client, messageId) => fromReadable(web.branchState(client, messageId));

/** @type {typeof import("./state.js").attachmentsState} */
export const attachmentsState = (client) => fromReadable(web.attachmentsState(client));

/** @type {typeof import("./state.js").temporaryChatState} */
export const temporaryChatState = (client) => fromReadable(web.temporaryChatState(client));

/** @type {typeof import("./state.js").surfaceState} */
export const surfaceState = (client, surfaceId) => fromReadable(web.surfaceState(client, surfaceId));

/** @type {typeof import("./state.js").surfacesState} */
export const surfacesState = (client) => fromReadable(web.surfacesState(client));

/** @type {typeof import("./state.js").contextTraceState} */
export const contextTraceState = (client) => fromReadable(web.contextTraceState(client));

/** @type {typeof import("./state.js").skillsState} */
export const skillsState = (client) => fromReadable(web.skillsState(client));

/** @type {typeof import("./state.js").toolsState} */
export const toolsState = (client) => fromReadable(web.toolsState(client));

/** @type {typeof import("./state.js").jobsState} */
export const jobsState = (client) => fromReadable(web.jobsState(client));

/** @type {typeof import("./state.js").threadListState} */
export const threadListState = (client) => fromReadable(web.threadListState(client));

/** @type {typeof import("./state.js").composerState} */
export const composerState = (client, options) => fromReadable(web.composerState(client, options));

/** @type {typeof import("./state.js").runState} */
export const runState = (client, pick, equal) => fromReadable(web.runState(client, pick, equal));

/** @type {typeof import("./state.js").actionState} */
export const actionState = (client, action, options) => fromReadable(web.actionState(client, action, options));
