// Words selected in the conversation: "Add to chat" and "Ask in side chat". It reads the selection the browser already
// made and never replaces it. The bar waits for the pointer to come up, sits below the words on a touch screen (the
// system's own callout opens above), and both actions are on the keyboard too: Alt+Enter, Alt+Shift+Enter.

import type { ExcerptClip } from "@supersolutions/super-harness-core";
import { DEFAULT_SELECTION_AREA, readSelectedWords, type Labels, type SelectedWords } from "@supersolutions/super-chat-ui-core";

export type SelectionOptions = {
  labels: () => Labels;
  /** "Add to chat". Omit and it is not offered. */
  add?: (clip: ExcerptClip) => void;
  /** "Ask in side chat". Omit and it is not offered. */
  ask?: (clip: ExcerptClip) => void;
};

const isCoarse = () => typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

/** Offer the actions for words selected in the conversation inside `root`. Returns the stop. */
export function watchSelection(root: HTMLElement, options: SelectionOptions): () => void {
  let shown: SelectedWords | null = null;
  let bar: HTMLElement | null = null;
  let pointerDown = false;
  let frame = 0;

  const hide = () => {
    shown = null;
    bar?.remove();
    bar = null;
  };
  const act = (what: "add" | "ask", clip: ExcerptClip) => {
    options[what]?.(clip);
    window.getSelection()?.removeAllRanges();
    hide();
  };
  const show = (words: SelectedWords) => {
    shown = words;
    const labels = options.labels();
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "sc-selbar";
      bar.setAttribute("role", "toolbar");
      // Pressing a button must not move the selection.
      for (const type of ["mousedown", "pointerdown"]) bar.addEventListener(type, (event) => event.preventDefault());
      // In the page, not in the chat: it is `position: fixed`, and a transformed ancestor would move it.
      document.body.appendChild(bar);
    }
    bar.setAttribute("aria-label", labels.selectionActions);
    bar.replaceChildren(
      ...(["add", "ask"] as const).flatMap((what) => {
        if (!options[what]) return [];
        const button = document.createElement("button");
        button.type = "button";
        button.className = "sc-selbar__btn";
        button.textContent = what === "add" ? labels.addToChat : labels.askInSideChat;
        button.title = what === "add" ? "Alt+Enter" : "Alt+Shift+Enter";
        button.addEventListener("click", () => shown && act(what, shown.clip));
        return [button];
      }),
    );
    const coarse = isCoarse();
    const width = window.innerWidth;
    const centre = Math.min(Math.max((words.rect.left + words.rect.right) / 2, 130), Math.max(130, width - 130));
    const below = coarse || words.rect.top < 56;
    bar.toggleAttribute("data-below", below);
    bar.style.left = `${centre}px`;
    bar.style.top = `${below ? words.rect.bottom + (coarse ? 18 : 8) : words.rect.top - 8}px`;
  };
  const read = () => {
    if (!options.add && !options.ask) return hide();
    const selection = window.getSelection();
    const inside = selection?.rangeCount && root.contains(selection.getRangeAt(0).startContainer);
    const words = inside ? readSelectedWords(DEFAULT_SELECTION_AREA, selection) : null;
    if (words) show(words);
    else hide();
  };
  const later = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(read);
  };

  const onSelection = () => {
    if (!pointerDown) later();
  };
  const down = (event: PointerEvent) => {
    if (event.target instanceof Node && bar?.contains(event.target)) return;
    pointerDown = true;
    hide();
  };
  const up = () => {
    if (!pointerDown) return;
    pointerDown = false;
    // The selection settles a tick after the pointer comes up.
    setTimeout(later, 0);
  };
  const key = (event: KeyboardEvent) => {
    if (!shown) return;
    if (event.key === "Escape") return hide();
    if (!event.altKey || event.key !== "Enter") return;
    const what = event.shiftKey ? "ask" : "add";
    if (!options[what]) return;
    event.preventDefault();
    act(what, shown.clip);
  };
  document.addEventListener("selectionchange", onSelection);
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("pointercancel", up, true);
  document.addEventListener("keydown", key);
  window.addEventListener("scroll", later, true);
  window.addEventListener("resize", later);
  return () => {
    cancelAnimationFrame(frame);
    hide();
    document.removeEventListener("selectionchange", onSelection);
    document.removeEventListener("pointerdown", down, true);
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("pointercancel", up, true);
    document.removeEventListener("keydown", key);
    window.removeEventListener("scroll", later, true);
    window.removeEventListener("resize", later);
  };
}
