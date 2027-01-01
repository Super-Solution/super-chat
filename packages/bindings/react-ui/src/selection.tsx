"use client";

// Words selected in the conversation: "Add to chat" and "Ask in side chat".
//
// Select a few words of an answer and a small bar appears beside them with two buttons. "Add to
// chat" puts the words above the composer as a chip that rides with the next message;
// "Ask in side chat" opens the side chat (side-chat.tsx) with the words already attached, so a
// question about one sentence does not have to be asked in, and clutter, the main conversation.
//
// It reads the selection the browser already made, and never replaces it. So it works for
// anything inside the area it watches that can be selected — an answer, the user's own message, a
// table, a card's text — with no wiring in each of them, and keeps the platform's own selection
// handles, copy and drag on every device.
//
// Three decisions worth knowing:
//   - The bar waits for the pointer to come up. A bar that follows the selection while it is
//     still being dragged chases the cursor and covers the words being chosen. A selection made
//     with the keyboard, or with a touch handle, has no pointer to wait for and shows at once.
//   - On a touch screen the bar sits BELOW the selection. The system callout (copy, look up)
//     opens above it and would cover the bar. (The document previewer's own quote bar sits under
//     the document for the same reason; this one follows the selection because a conversation is
//     too long to put a bar at the end of.)
//   - The bar never takes focus or the selection from the page: pressing it does not collapse
//     the selection, and the same two actions are on the keyboard (Alt+Enter adds, Alt+Shift+Enter
//     asks), because a selection made with the keyboard should not need the mouse to finish.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ExcerptClip } from "@supersolutions/super-harness-core";
import { useContextClips } from "./clips.js";
import { DEFAULT_SELECTION_AREA, readSelectedWords, type SelectedWords } from "@supersolutions/super-chat-ui-core";

export { DEFAULT_SELECTION_AREA, readSelectedWords, type SelectedWords };
import { useOptionalSideChat } from "./side-chat.js";
import { useLabels } from "./labels.js";

export type SelectionActionsProps = {
  /** CSS selector of the areas where a selection offers the actions. Default `.sc-thread`. */
  area?: string;
  /** Called after "Add to chat", with the clip that was added. The composer takes focus when this is not given. */
  onAdded?: (clip: ExcerptClip) => void;
  /** Hide "Add to chat" (a host whose composer takes no clips). Default shown when a `ContextClipProvider` is mounted. */
  addToChat?: boolean;
  /** Hide "Ask in side chat". Default shown when a `SideChatProvider` is mounted. */
  askInSideChat?: boolean;
};

const isCoarse = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

/**
 * The bar. Mount it once, anywhere under the providers and outside any element with a transform (it is
 * `position: fixed`, anchored to the selection). It draws nothing at all when neither action is available.
 */
export function SelectionActions({ area = DEFAULT_SELECTION_AREA, onAdded, addToChat = true, askInSideChat = true }: SelectionActionsProps) {
  const labels = useLabels();
  const bus = useContextClips();
  const side = useOptionalSideChat();
  const canAdd = addToChat && !!bus;
  const canAsk = askInSideChat && !!side;
  const [shown, setShown] = useState<SelectedWords | null>(null);
  const pointerDown = useRef(false);
  const latest = useRef(shown);
  latest.current = shown;
  const bar = useRef<HTMLDivElement>(null);

  // What the actions need, read when one runs: the listeners below are set up once per area.
  const wiring = useRef({ bus, side, onAdded });
  wiring.current = { bus, side, onAdded };
  const act = useCallback((what: "add" | "ask", clip: ExcerptClip) => {
    const { bus: clips, side: sideChat, onAdded: added } = wiring.current;
    if (what === "add" && clips) {
      clips.add(clip);
      if (added) added(clip);
      else document.querySelector<HTMLElement>(".sc-composer__input")?.focus({ preventScroll: true });
    } else if (what === "ask" && sideChat) sideChat.openWith(clip);
    window.getSelection()?.removeAllRanges();
    setShown(null);
  }, []);

  const read = useCallback(() => {
    if (!canAdd && !canAsk) return;
    const next = readSelectedWords(area);
    setShown((prev) => {
      if (!next) return prev ? null : prev;
      // The same words in the same place: keep the object, so nothing redraws while the selection settles.
      if (prev && prev.clip.id === next.clip.id && Math.abs(prev.rect.top - next.rect.top) < 1 && Math.abs(prev.rect.left - next.rect.left) < 1) return prev;
      return next;
    });
  }, [area, canAdd, canAsk]);

  useEffect(() => {
    if (!canAdd && !canAsk) return;
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(read);
    };
    const onSelection = () => {
      // While the pointer is down the user is still choosing; the bar waits for it to come up.
      if (pointerDown.current) return;
      later();
    };
    const down = (e: PointerEvent) => {
      // A press on the bar itself is not the start of a new selection.
      if (e.target instanceof Node && bar.current?.contains(e.target)) return;
      pointerDown.current = true;
      setShown(null);
    };
    const up = () => {
      if (!pointerDown.current) return;
      pointerDown.current = false;
      // The selection settles a tick after the pointer comes up.
      setTimeout(later, 0);
    };
    const key = (e: KeyboardEvent) => {
      const current = latest.current;
      if (e.key === "Escape" && current) {
        setShown(null);
        return;
      }
      if (!current || !e.altKey || e.key !== "Enter") return;
      if (e.shiftKey ? !canAsk : !canAdd) return;
      e.preventDefault();
      act(e.shiftKey ? "ask" : "add", current.clip);
    };
    document.addEventListener("selectionchange", onSelection);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    document.addEventListener("keydown", key);
    // The bar is anchored to the words: it follows them when the page scrolls or resizes.
    window.addEventListener("scroll", later, true);
    window.addEventListener("resize", later);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", onSelection);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", later, true);
      window.removeEventListener("resize", later);
    };
  }, [read, canAdd, canAsk, act]);

  if (!shown || typeof document === "undefined" || (!canAdd && !canAsk)) return null;

  // Above the words on a pointer device, below them on a touch screen, and inside the window either way.
  const coarse = isCoarse();
  const width = window.innerWidth;
  const centre = Math.min(Math.max((shown.rect.left + shown.rect.right) / 2, 130), Math.max(130, width - 130));
  const below = coarse || shown.rect.top < 56;
  const top = below ? shown.rect.bottom + (coarse ? 18 : 8) : shown.rect.top - 8;
  // Pressing a button must not move the selection: keep the mouse and the touch from taking focus.
  const keep = (e: { preventDefault(): void }) => e.preventDefault();

  return (
    <div
      ref={bar}
      className="sc-selbar"
      role="toolbar"
      aria-label={labels.selectionActions}
      data-below={below ? "" : undefined}
      style={{ left: centre, top }}
      onMouseDown={keep}
      onPointerDown={keep}
    >
      {canAdd ? (
        <button type="button" className="sc-selbar__btn" onClick={() => act("add", shown.clip)} title="Alt+Enter">
          {labels.addToChat}
        </button>
      ) : null}
      {canAsk ? (
        <button type="button" className="sc-selbar__btn" onClick={() => act("ask", shown.clip)} title="Alt+Shift+Enter">
          {labels.askInSideChat}
        </button>
      ) : null}
    </div>
  );
}
