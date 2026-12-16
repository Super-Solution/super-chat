"use client";

// The context the composer primitives read. Its own module so that a primitive (the rich input) and
// the default arrangement (composer.tsx) can both reach it without importing each other.

import { createContext, useContext, type ReactNode } from "react";
import type { ComposerState } from "./composer.js";

export const ComposerContext = /* @__PURE__ */ createContext<ComposerState | null>(null);

/** The composer of the nearest `ComposerRoot` or `ComposerProvider`. Throws outside one: a primitive there would do nothing. */
export function useComposerContext(): ComposerState {
  const state = useContext(ComposerContext);
  if (!state) throw new Error("Composer primitives must be rendered inside <ComposerRoot> (Composer.Root).");
  return state;
}

/**
 * Give the primitives a composer you built yourself, with no `<form>` and no `AgentProvider`: a state
 * from `useComposer()` you render somewhere else, or one that sends through your own callback (this
 * is how `AgentInput` runs on the primitives without a thread).
 */
export function ComposerProvider({ value, children }: { value: ComposerState; children?: ReactNode }) {
  return <ComposerContext.Provider value={value}>{children}</ComposerContext.Provider>;
}
