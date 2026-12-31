// The composer's `/` (skills) and `@` (tools) menu, as rules. A trigger only counts at a word boundary, so an email
// address or a file path does not open a menu.

export type SuggestItem = { id: string; label: string; hint?: string };

/** What the composer needs to know: is a menu open, and on what. */
export type TriggerState = { trigger: string; query: string; start: number } | null;

/**
 * Find an active trigger immediately before the caret.
 *
 * Returns null unless the trigger is at the start of the input or preceded by
 * whitespace, and the query since then contains no whitespace — once the user
 * types a space they have moved on and the menu should close.
 */
export function findTrigger(text: string, caret: number, triggers: string[]): TriggerState {
  for (let i = caret - 1; i >= 0; i -= 1) {
    const ch = text[i]!;
    if (/\s/.test(ch)) return null;
    if (triggers.includes(ch)) {
      const before = i === 0 ? "" : text[i - 1]!;
      if (i !== 0 && !/\s/.test(before)) return null;
      return { trigger: ch, query: text.slice(i + 1, caret), start: i };
    }
  }
  return null;
}

/** Case-insensitive substring match, prefix matches ranked first. */
export function rankItems(items: SuggestItem[], query: string): SuggestItem[] {
  if (!query) return items.slice(0, 8);
  const q = query.toLowerCase();
  return items
    .filter((i) => i.label.toLowerCase().includes(q) || i.id.toLowerCase().includes(q))
    .sort((a, b) => {
      const ap = a.label.toLowerCase().startsWith(q) || a.id.toLowerCase().startsWith(q) ? 0 : 1;
      const bp = b.label.toLowerCase().startsWith(q) || b.id.toLowerCase().startsWith(q) ? 0 : 1;
      return ap - bp;
    })
    .slice(0, 8);
}

/** Replace the trigger span with the chosen id, leaving a trailing space. */
export function applyPick(text: string, state: NonNullable<TriggerState>, caret: number, id: string): { text: string; caret: number } {
  const head = text.slice(0, state.start);
  const tail = text.slice(caret);
  const inserted = `${state.trigger}${id} `;
  return { text: head + inserted + tail, caret: head.length + inserted.length };
}

/** What the two triggers offer, from the client's skills and tools. */
export const suggestItems = (
  skills: readonly { id: string; name?: string; description?: string }[],
  tools: readonly { name: string; description?: string }[],
): { "/": SuggestItem[]; "@": SuggestItem[] } => ({
  "/": skills.map((s) => ({ id: s.id, label: s.name ?? s.id, hint: s.description })),
  "@": tools.map((t) => ({ id: t.name, label: t.name, hint: t.description })),
});
