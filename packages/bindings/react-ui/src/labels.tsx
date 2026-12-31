"use client";

// The React half of the labels: the words themselves are in ui-core, shared with every binding.
//
// A host overrides any subset (`<LabelsProvider labels={{ send: "Ask" }}>`) or swaps the whole language
// (`<LabelsProvider labels={zhTW}>`); providers nest. Without a provider the English defaults apply.

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { enLabels, mergeLabels, type Labels, type LabelsOverride } from "@supersolutions/super-chat-ui-core";

export { enLabels, zhTW, formatBytes } from "@supersolutions/super-chat-ui-core";
export type { ChatPanelLabels, ThreadListLabels, Labels, LabelsOverride } from "@supersolutions/super-chat-ui-core";

const Context = /* @__PURE__ */ createContext<Labels>(enLabels);

/** The words in force: the nearest provider's, or English. */
export function useLabels(): Labels {
  return useContext(Context);
}

/**
 * Sets the words for everything below it. `labels` may be a whole language
 * (`zhTW`) or a few words; what it leaves out comes from the provider above, or
 * English.
 */
export function LabelsProvider({ labels, children }: { labels: LabelsOverride; children: ReactNode }) {
  const parent = useContext(Context);
  const merged = useMemo<Labels>(() => mergeLabels(parent, labels), [parent, labels]);
  return <Context.Provider value={merged}>{children}</Context.Provider>;
}
