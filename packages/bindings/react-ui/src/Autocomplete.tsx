"use client";

// Trigger-menu for the composer: `/` for skills, `@` for tools. The matching rules are ui-core's; this draws the menu.

import { useEffect, useMemo, useState } from "react";
import { suggestItems, type SuggestItem } from "@supersolutions/super-chat-ui-core";

export { findTrigger, rankItems, applyPick, type SuggestItem, type TriggerState } from "@supersolutions/super-chat-ui-core";

export function SuggestMenu({
  items,
  active,
  onPick,
}: {
  items: SuggestItem[];
  active: number;
  onPick: (item: SuggestItem) => void;
}) {
  if (!items.length) return null;
  return (
    <ul className="sc-suggest" role="listbox">
      {items.map((it, i) => (
        <li key={it.id}>
          <button
            type="button"
            role="option"
            aria-selected={i === active}
            className={`sc-suggest__item${i === active ? " sc-suggest__item--active" : ""}`}
            // mousedown, not click: click fires after blur, and blur closes the
            // menu — the button would be gone before the click landed.
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(it);
            }}
          >
            <span className="sc-suggest__label">{it.label}</span>
            {it.hint ? <span className="sc-suggest__hint sc-muted">{it.hint}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Keeps the highlighted row in range as the list changes under it. */
export function useActiveIndex(length: number): [number, (n: number) => void] {
  const [active, setActive] = useState(0);
  useEffect(() => {
    setActive((a) => (a >= length ? 0 : a));
  }, [length]);
  return [Math.min(active, Math.max(0, length - 1)), setActive];
}

export const useSuggestItems = (skills: { id: string; name?: string; description?: string }[], tools: { name: string; description?: string }[]) =>
  useMemo(() => suggestItems(skills, tools), [skills, tools]);
