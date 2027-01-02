// What a turn did to memory, beside its answer: "Remembered" when it saved a fact, "Forgot" when it removed one.

import type { ContentPart } from "@supersolutions/super-harness-core";
import { memoryNotesOf, type Labels, type MemoryNote } from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "./dom.js";

/** When each note was first drawn live, so the saved answer that replaces the live turn picks its motion up where it was. */
const seen = new Map<string, number>();
/** The note's whole entrance in styles.css. */
const MOTION_MS = 440;
function ageOf(id: string, live: boolean): number | undefined {
  const now = Date.now();
  let at = seen.get(id);
  if (at === undefined) {
    if (!live) return undefined; // a note from history is simply there
    for (const [k, t] of seen) if (now - t > MOTION_MS) seen.delete(k);
    seen.set(id, (at = now));
  }
  return now - at < MOTION_MS ? now - at : undefined;
}

type ChipProps = { id: string; type: MemoryNote["type"]; words: string; detail: string; live: boolean; onOpen?: () => void; key?: string };

const chip = view<ChipProps, { age?: number }>({
  // Read once: a later draw must not move the motion's start.
  state: ({ id, live }) => ({ age: ageOf(id, live) }),
  render: ({ type, words, detail, onOpen }, { age }) => {
    const props = {
      class: `sc-memnote sc-memnote--${type}${age !== undefined ? " sc-memnote--new" : ""}`,
      style: age ? { "--sc-age": `-${age}ms` } : undefined,
      title: detail,
    };
    const body = [
      h(
        "svg",
        { class: "sc-memnote__mark", viewBox: "0 0 16 16", width: 12, height: 12, "aria-hidden": "true", fill: "none", stroke: "currentColor", "stroke-width": "1.75", "stroke-linecap": "round", "stroke-linejoin": "round" },
        h("path", { pathLength: 1, d: type === "remembered" ? "M3.5 8.5l3 3 6-6.5" : "M4 8h8" }),
      ),
      h("span", { class: "sc-memnote__label" }, h("span", null, h("span", null, words))),
    ];
    return onOpen ? h("button", { type: "button", ...props, onClick: onOpen }, body) : h("span", props, body);
  },
});

export function memoryNotes(parts: readonly ContentPart[], labels: Labels, onOpen?: (key: string) => void, live = false): VNode | null {
  // One note per kind, however many facts the turn touched; the first one is where it opens.
  const groups = new Map<MemoryNote["type"], MemoryNote[]>();
  for (const note of memoryNotesOf(parts)) groups.set(note.type, [...(groups.get(note.type) ?? []), note]);
  if (!groups.size) return null;
  return h(
    "div",
    { key: "memory", class: "sc-memnotes" },
    [...groups].map(([type, notes]) =>
      chip({
        key: type,
        id: `${notes[0]!.callId}:${type}`,
        type,
        words: type === "remembered" ? labels.memoryRemembered : labels.memoryForgot,
        detail: notes.map((n) => (n.type === "remembered" ? n.value : n.key)).join("\n"),
        live,
        onOpen: onOpen ? () => onOpen(notes[0]!.key) : undefined,
      }),
    ),
  );
}
