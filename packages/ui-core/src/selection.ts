// Reading the words selected in a conversation, for "Add to chat" and "Ask in side chat".

import type { ExcerptClip } from "@supersolutions/super-harness-core";

/** Where the bar offers itself by default: the conversation. */
export const DEFAULT_SELECTION_AREA = ".sc-thread";

/** Never offered inside these: another control already owns the selection there. */
const EXCLUDED = ".sc-composer, textarea, input, [contenteditable='true'], .sc-doc__body, [data-sc-no-selection-actions]";

/** One selection, as far as the bar needs to know it. */
export type SelectedWords = { clip: ExcerptClip; rect: { left: number; right: number; top: number; bottom: number } };

const elementOf = (node: Node | null): Element | null => (node instanceof Element ? node : (node?.parentElement ?? null));

/** A short, stable id for the words: selecting the same words twice is one chip. */
function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i += 1) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/**
 * The words selected inside `area`, or null. Pure over the browser's selection so a test can drive it
 * with a real Range. Selections that start and end in different messages are accepted: the words
 * are what the user chose, wherever they are.
 */
export function readSelectedWords(area: string, selection: Selection | null = typeof window === "undefined" ? null : window.getSelection()): SelectedWords | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const start = elementOf(range.startContainer);
  const end = elementOf(range.endContainer);
  const root = start?.closest(area);
  if (!start || !end || !root || !root.contains(end)) return null;
  if (start.closest(EXCLUDED) || end.closest(EXCLUDED)) return null;
  const text = selection.toString().replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) return null;
  const message = start.closest<HTMLElement>("[data-message-id]") ?? start.closest<HTMLElement>(".sc-msg");
  const role = message?.classList.contains("sc-msg--user") ? "user" : "assistant";
  const messageId = message?.dataset.messageId;
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return {
    clip: {
      kind: "excerpt",
      id: `excerpt:${messageId ?? "live"}:${hash(text)}`,
      text,
      from: { role, ...(messageId ? { messageId } : {}) },
    },
    rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
  };
}
