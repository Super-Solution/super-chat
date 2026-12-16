"use client";

// The memory screen: the facts an agent keeps across conversations (a `MemoryStore`), listed newest
// first, each one editable and deletable, with "clear all" and an undo for both kinds of delete.
//
//   const memory = useMemoryManager(store, { vars });   headless: draw it yourself
//   <MemoryPanel store={store} vars={vars} />            or this default drawing
//
// Where the panel sits is the host's layout (a drawer, a sheet, a settings page), as with
// `ChatPanel`. The conversation points at it: a turn that called `remember` shows a small note
// beside the answer, and `Thread`'s `onOpenMemory` is what that note opens.
//
// The state lives in `createMemoryManager` (ui-core), so another binding reads the same rules.
// A fact's `source` shows as a quiet word beside its time (the host's starting facts, the person's
// own edits, facts shared by every scope); shared facts are read-only here, so they have no buttons.
//
// Motion answers what just happened and nothing else: a deleted row folds away, a returning or newly
// arrived one unfolds where it belongs, a saved fact slides to its new place at the top and is tinted
// for a moment, as is the fact a note opened the panel at. Under reduced motion all of it is instant
// except the fades, which carry the feedback without moving anything. Durations are styles.css tokens.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import type { ContentPart, MemoryEntry, MemoryStore, MemorySuggestionQueue } from "@supersolutions/super-chat-core";
import {
  createMemoryManager,
  memoryNotesOf,
  type MemoryManager,
  type MemoryManagerSnapshot,
  type MemoryNote,
} from "@supersolutions/super-chat-ui-core";
import { useLabels, type Labels } from "./labels.js";

export type UseMemoryManagerOptions = {
  /** Host scoping passed to every store call (a user id, a workspace), as the agent passes it. */
  vars?: Record<string, unknown>;
  /** A memory extractor's approval queue, listed as suggestions. */
  suggestions?: MemorySuggestionQueue;
};

export type MemoryManagerState = MemoryManagerSnapshot & Omit<MemoryManager, "get" | "subscribe">;

const isManager = (source: MemoryStore | MemoryManager): source is MemoryManager =>
  typeof (source as MemoryManager).get === "function" && typeof (source as MemoryManager).undo === "function";

/**
 * The facts in a store, kept current, and what can be done to them. Pass a `MemoryStore` (a manager
 * is made for it and kept while the store and `vars` stay the same), or a manager made with
 * `createMemoryManager` to share one between several readers.
 */
export function useMemoryManager(source: MemoryStore | MemoryManager, options: UseMemoryManagerOptions = {}): MemoryManagerState {
  // Compared by content: a host that writes `vars={{ userId }}` inline must not start over every render.
  const varsKey = JSON.stringify(options.vars ?? null);
  const manager = useMemo(
    () => (isManager(source) ? source : createMemoryManager(source, { vars: options.vars, suggestions: options.suggestions })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [source, varsKey, options.suggestions],
  );
  const snapshot = useSyncExternalStore(manager.subscribe, manager.get, manager.get);
  return useMemo(
    () => ({
      ...snapshot,
      refresh: manager.refresh,
      update: manager.update,
      remove: manager.remove,
      clear: manager.clear,
      undo: manager.undo,
      dismissUndo: manager.dismissUndo,
      acceptSuggestion: manager.acceptSuggestion,
      dismissSuggestion: manager.dismissSuggestion,
    }),
    [snapshot, manager],
  );
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `Today 14:05`, `Yesterday 09:30`, or the date. 24-hour, so it reads the same in every language. */
export function memoryTime(at: number, labels: Pick<Labels, "today" | "yesterday">, now = Date.now()): string {
  const d = new Date(at);
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(new Date(now)) - midnight(d)) / 86_400_000);
  const clock = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (days === 0) return `${labels.today} ${clock}`;
  if (days === 1) return `${labels.yesterday} ${clock}`;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function PencilIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M10.6 2.6a1.5 1.5 0 0 1 2.1 0l.7.7a1.5 1.5 0 0 1 0 2.1L6 12.8 2.5 13.5l.7-3.5 7.4-7.4Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.75 4.25h10.5M6.25 4.25V2.75h3.5v1.5M4.25 4.25l.6 8.6a1 1 0 0 0 1 .9h4.3a1 1 0 0 0 1-.9l.6-8.6" />
    </svg>
  );
}

/** A bookmark: something kept. For a host's button that opens the memory screen. */
export function MemoryIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
      <path d="M4.25 2.25h7.5v11.5L8 11.25l-3.75 2.5V2.25Z" />
    </svg>
  );
}

export type MemoryPanelProps = {
  /** The store to show, or a manager shared with other readers. */
  store: MemoryStore | MemoryManager;
  vars?: Record<string, unknown>;
  /** A fact to bring into view and mark, e.g. the one a note in the conversation was about. */
  focusKey?: string;
  /** Draws a close button in the header when given. */
  onClose?: () => void;
  className?: string;
  /**
   * A memory extractor's approval queue (`createMemoryExtractor({ approval: "queue" }).suggestions`):
   * its facts are listed above the kept ones, each with Remember and Dismiss.
   */
  suggestions?: MemorySuggestionQueue;
};

/** False on the server, in a test DOM without `matchMedia`, and when the person asked for less motion. */
const motionOk = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** How long a leaving row or undo bar stays mounted: its fold is `--sc-dur-1`, with a frame to spare. */
const LEAVE_MS = 160;
/** The tint over a fact, `sc-memory-mark` in styles.css. */
const TINT_MS = 1600;
/** A row moving to its new place: `--sc-dur-3` on `--sc-ease-in-out`. */
const MOVE = { duration: 320, easing: "cubic-bezier(0.4, 0, 0.2, 1)" };

type Leaving = { entry: MemoryEntry; index: number };

/**
 * The default memory screen. It fills its container's width; give it the height of the drawer or
 * sheet it sits in and the list scrolls.
 */
export function MemoryPanel({ store, vars, focusKey, onClose, className, suggestions: queue }: MemoryPanelProps) {
  const labels = useLabels();
  const memory = useMemoryManager(store, { vars, suggestions: queue });
  const [editing, setEditing] = useState<string | null>(null);
  // The fact to tint: the one the panel was opened at, then each one saved (a new number restarts the
  // tint). Cleared once the tint is over, so a row that leaves and comes back is not tinted again.
  const [tint, setTint] = useState<{ key: string; n: number } | null>(focusKey ? { key: focusKey, n: 0 } : null);
  const [tintFor, setTintFor] = useState(focusKey);
  if (tintFor !== focusKey) {
    setTintFor(focusKey);
    setTint(focusKey ? { key: focusKey, n: (tint?.n ?? 0) + 1 } : null);
  }
  useEffect(() => {
    if (!tint) return;
    const t = setTimeout(() => setTint(null), TINT_MS);
    return () => clearTimeout(t);
  }, [tint]);
  const list = useRef<HTMLUListElement>(null);

  // Opened again (or opened from a note): show what the store holds now, for a store that cannot say it changed.
  useEffect(() => {
    void memory.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);

  const { entries, status, failure, removed, suggestions } = memory;

  // Rows that left stay a moment, folding away where they were; rows that appear after the list
  // first loaded (a returned delete, a fact written while the panel is open) unfold in place.
  const [shown, setShown] = useState(entries);
  const [leaving, setLeaving] = useState<Leaving[]>([]);
  const seen = useRef<Set<string> | null>(null);
  const entering = useRef(new Map<string, number>());
  if (status === "ready" && !seen.current) seen.current = new Set(entries.map((e) => e.key));
  if (shown !== entries) {
    const now = new Set(entries.map((e) => e.key));
    const left = shown.flatMap((entry, index) => (now.has(entry.key) ? [] : [{ entry, index }]));
    const keep = leaving.filter((l) => !now.has(l.entry.key) && !left.some((x) => x.entry.key === l.entry.key));
    for (const l of left) seen.current?.delete(l.entry.key);
    let batch = 0;
    if (seen.current)
      for (const e of entries)
        if (!seen.current.has(e.key)) {
          seen.current.add(e.key);
          entering.current.set(e.key, Math.min(batch++, 8));
        }
    setShown(entries);
    setLeaving(motionOk() ? [...keep, ...left] : []);
  }
  useEffect(() => {
    if (!leaving.length) return;
    const t = setTimeout(() => setLeaving([]), LEAVE_MS);
    return () => clearTimeout(t);
  }, [leaving]);
  const rows: { entry: MemoryEntry; leaving?: true }[] = entries.map((entry) => ({ entry }));
  for (const l of [...leaving].sort((a, b) => a.index - b.index)) rows.splice(Math.min(l.index, rows.length), 0, { entry: l.entry, leaving: true });

  // The undo bar folds away too when it goes, rather than letting the list jump up under it.
  const [bar, setBar] = useState(removed);
  if (removed && removed !== bar) setBar(removed);
  const barLeaving = !removed && bar !== null;
  useEffect(() => {
    if (!barLeaving) return;
    const t = setTimeout(() => setBar(null), motionOk() ? LEAVE_MS : 0);
    return () => clearTimeout(t);
  }, [barLeaving]);
  const undoing = removed ?? (barLeaving ? bar : null);

  // A row whose place changed (a saved fact goes to the top) moves there instead of jumping:
  // where each row was is read while the DOM still shows the old order, and played back from there.
  const order = rows.map((r) => r.entry.key).join("\n");
  const lastOrder = useRef(order);
  const before = useRef<Map<string, number> | null>(null);
  if (order !== lastOrder.current && list.current && motionOk()) {
    before.current = new Map([...list.current.children].map((li) => [(li as HTMLElement).dataset.key ?? "", (li as HTMLElement).offsetTop]));
  }
  useLayoutEffect(() => {
    lastOrder.current = order;
    const was = before.current;
    before.current = null;
    if (!was || !list.current) return;
    for (const li of list.current.children) {
      const el = li as HTMLElement;
      const from = was.get(el.dataset.key ?? "");
      const dy = from === undefined ? 0 : from - el.offsetTop;
      if (Math.abs(dy) < 1 || !el.animate) continue;
      // The row travelling up (the one just saved) passes over the rows making room for it.
      if (dy > 0) el.style.zIndex = "1";
      el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], MOVE).finished.then(
        () => (el.style.zIndex = ""),
        () => (el.style.zIndex = ""),
      );
    }
  }, [order]);

  return (
    <section className={`sc-memory${className ? ` ${className}` : ""}`} aria-label={labels.memory}>
      <header className="sc-memory__header">
        <h2 className="sc-memory__title">{labels.memory}</h2>
        {entries.some((e) => e.source !== "shared") ? (
          <button
            type="button"
            className="sc-btn sc-btn--ghost sc-btn--sm sc-memory__clear"
            onClick={() => {
              setEditing(null);
              void memory.clear();
            }}
          >
            {labels.memoryClearAll}
          </button>
        ) : null}
        {onClose ? (
          <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm sc-memory__close" aria-label={labels.memoryClose} onClick={onClose}>
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        ) : null}
      </header>

      {undoing ? (
        <div className={`sc-memory__fold${removed ? "" : " sc-memory__fold--leaving"}`}>
          <div className="sc-memory__clip">
            <div className="sc-memory__undo" role="status">
              <span>{undoing.kind === "all" ? labels.memoryCleared(undoing.entries.length) : labels.memoryDeleted}</span>
              <button type="button" className="sc-btn sc-btn--sm" disabled={!removed} onClick={() => void memory.undo()}>
                {labels.memoryUndo}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {failure ? (
        <p className="sc-memory__failure" role="alert">
          {labels.memoryFailed(failure === "accept" ? "save" : failure)}
          {failure === "load" ? (
            <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm" onClick={() => void memory.refresh()}>
              {labels.retry}
            </button>
          ) : null}
        </p>
      ) : null}

      {suggestions.length ? (
        <section className="sc-memory__suggested" aria-label={labels.memorySuggested}>
          <h3 className="sc-memory__subtitle">{labels.memorySuggested}</h3>
          <ul className="sc-memory__list">
            {suggestions.map((s) => (
              <li key={s.id} className="sc-memory__item sc-memory__suggestion">
                <div className="sc-memory__clip">
                  <div className="sc-memory__row">
                    <div className="sc-memory__text">
                      <p className="sc-memory__value">{s.value}</p>
                      {s.replaces ? <p className="sc-memory__meta sc-muted">{labels.memoryReplaces(s.replaces.value)}</p> : null}
                    </div>
                    <div className="sc-memory__actions">
                      <button type="button" className="sc-btn sc-btn--sm" onClick={() => void memory.acceptSuggestion(s.id)}>
                        {labels.memoryAccept}
                      </button>
                      <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm" onClick={() => memory.dismissSuggestion(s.id)}>
                        {labels.memoryDismiss}
                      </button>
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {status === "ready" && !rows.length ? <p className="sc-memory__empty sc-muted">{labels.memoryEmpty}</p> : null}
      {rows.length ? (
        <ul ref={list} className="sc-memory__list">
          {rows.map(({ entry, leaving: out }) => (
            <MemoryRow
              key={entry.key}
              entry={entry}
              leaving={out}
              enter={entering.current.get(entry.key)}
              focused={entry.key === focusKey}
              tint={tint?.key === entry.key ? tint.n : undefined}
              editing={editing === entry.key}
              onEdit={() => setEditing(entry.key)}
              onCancel={() => setEditing(null)}
              onSave={(value) => {
                setEditing(null);
                setTint((t) => ({ key: entry.key, n: (t?.n ?? 0) + 1 }));
                void memory.update(entry.key, value);
              }}
              onDelete={() => {
                if (editing === entry.key) setEditing(null);
                void memory.remove(entry.key);
              }}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function MemoryRow({
  entry,
  leaving,
  enter,
  focused,
  tint,
  editing,
  onEdit,
  onCancel,
  onSave,
  onDelete,
}: {
  entry: MemoryEntry;
  /** Deleted, and folding away. */
  leaving?: boolean;
  /** Appeared after the list loaded: unfolds, this many steps after the first of its batch. */
  enter?: number;
  focused: boolean;
  /** Tinted briefly; a new number tints it again. */
  tint?: number;
  editing: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onSave: (value: string) => void;
  onDelete: () => void;
}) {
  const labels = useLabels();
  const [draft, setDraft] = useState(entry.value);
  // Fixed at mount: a row unfolds once, however often the list renders after.
  const [unfold] = useState(enter);
  const row = useRef<HTMLLIElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const id = `sc-memory-${entry.key.replace(/[^\w-]/g, "_")}`;

  useEffect(() => {
    if (focused) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [focused]);
  useEffect(() => {
    const el = box.current;
    if (!editing || !el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [editing]);

  const close = () => {
    onCancel();
    requestAnimationFrame(() => editButton.current?.focus());
  };
  const save = () => {
    const words = draft.trim();
    if (!words) return;
    if (words === entry.value) close();
    else {
      onSave(words);
      requestAnimationFrame(() => editButton.current?.focus());
    }
  };

  const cls = `sc-memory__item${focused ? " sc-memory__item--focus" : ""}${editing ? " sc-memory__item--editing" : ""}${
    unfold !== undefined ? " sc-memory__item--enter" : ""
  }${leaving ? " sc-memory__item--leaving" : ""}`;
  return (
    <li
      ref={row}
      className={cls}
      data-key={entry.key}
      aria-hidden={leaving || undefined}
      style={unfold ? ({ "--sc-i": unfold } as CSSProperties) : undefined}
    >
      {tint !== undefined ? <span key={tint} className="sc-memory__mark" aria-hidden /> : null}
      <div className="sc-memory__clip">
        <div className="sc-memory__row">
          {editing ? (
            <div className="sc-memory__edit">
              <textarea
                ref={box}
                className="sc-memory__input"
                rows={3}
                value={draft}
                aria-label={labels.memoryEdit}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    close();
                  } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    save();
                  }
                }}
              />
              <div className="sc-memory__editbar">
                <button type="button" className="sc-btn sc-btn--primary sc-btn--sm" disabled={!draft.trim()} onClick={save}>
                  {labels.memorySave}
                </button>
                <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm" onClick={close}>
                  {labels.cancel}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="sc-memory__text">
                <p className="sc-memory__value" id={id}>
                  {entry.value}
                </p>
                <div className="sc-memory__meta sc-muted">
                  <time className="sc-memory__time" dateTime={new Date(entry.updatedAt).toISOString()}>
                    {memoryTime(entry.updatedAt, labels)}
                  </time>
                  {entry.source && entry.source !== "model" ? (
                    <span className={`sc-memory__source sc-memory__source--${entry.source}`}>{labels.memorySource(entry.source)}</span>
                  ) : null}
                </div>
              </div>
              {entry.source === "shared" ? null : (
                <div className="sc-memory__actions">
                  <button
                    ref={editButton}
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--sm sc-memory__icon"
                    aria-label={labels.memoryEdit}
                    aria-describedby={id}
                    title={labels.memoryEdit}
                    onClick={() => {
                      setDraft(entry.value);
                      onEdit();
                    }}
                  >
                    <PencilIcon />
                  </button>
                  <button
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--sm sc-memory__icon"
                    aria-label={labels.memoryDelete}
                    aria-describedby={id}
                    title={labels.memoryDelete}
                    onClick={onDelete}
                  >
                    <TrashIcon />
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </li>
  );
}

/** When each note was first drawn live, so the saved answer that replaces the live turn picks its motion up where it was. */
const noteSeen = new Map<string, number>();
/** The note's whole entrance in styles.css: the words' fade ends 440ms in. */
const NOTE_MOTION_MS = 440;
function noteAge(id: string, live: boolean): number | undefined {
  const now = Date.now();
  let at = noteSeen.get(id);
  if (at === undefined) {
    if (!live) return undefined; // a note from history is simply there
    for (const [k, t] of noteSeen) if (now - t > NOTE_MOTION_MS) noteSeen.delete(k);
    noteSeen.set(id, (at = now));
  }
  return now - at < NOTE_MOTION_MS ? now - at : undefined;
}

/**
 * What a turn did to memory, beside its answer: "Remembered" when it saved a fact, "Forgot" when it
 * removed one. With `onOpen` each note is a button that opens the memory screen at that fact.
 *
 * `live` is the turn still being written: its notes arrive in three beats, the mark drawing itself
 * in a small capsule, the capsule widening, the words fading in. Once the turn is saved its notes are
 * drawn again, and continue that motion rather than restart it.
 *
 * The mark stays as the note's icon (a check for remembered, a struck line for forgot) rather than
 * turning back into a bookmark: it says what happened, a note from history looks the same as a live
 * one, and there is no second motion after the first has settled.
 */
export function MemoryNotes({ parts, onOpen, live }: { parts: readonly ContentPart[]; onOpen?: (key: string) => void; live?: boolean }) {
  const labels = useLabels();
  const notes = useMemo(() => memoryNotesOf(parts), [parts]);
  if (!notes.length) return null;
  // One note per kind, however many facts the turn touched; the first one is where it opens.
  const groups: { type: MemoryNote["type"]; notes: MemoryNote[] }[] = [];
  for (const note of notes) {
    const group = groups.find((g) => g.type === note.type);
    if (group) group.notes.push(note);
    else groups.push({ type: note.type, notes: [note] });
  }
  return (
    <div className="sc-memnotes">
      {groups.map(({ type, notes: group }) => (
        <MemoryNoteChip
          key={type}
          id={`${group[0]!.callId}:${type}`}
          type={type}
          words={type === "remembered" ? labels.memoryRemembered : labels.memoryForgot}
          detail={group.map((n) => (n.type === "remembered" ? n.value : n.key)).join("\n")}
          live={live}
          onOpen={onOpen ? () => onOpen(group[0]!.key) : undefined}
        />
      ))}
    </div>
  );
}

function MemoryNoteChip({
  id,
  type,
  words,
  detail,
  live,
  onOpen,
}: {
  id: string;
  type: MemoryNote["type"];
  words: string;
  detail: string;
  live?: boolean;
  onOpen?: () => void;
}) {
  // Read once: a later render must not move the motion's start.
  const [age] = useState(() => noteAge(id, Boolean(live)));
  const props = {
    className: `sc-memnote sc-memnote--${type}${age !== undefined ? " sc-memnote--new" : ""}`,
    style: age ? ({ "--sc-age": `-${age}ms` } as CSSProperties) : undefined,
    title: detail,
  };
  const body = (
    <>
      <svg className="sc-memnote__mark" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path pathLength={1} d={type === "remembered" ? "M3.5 8.5l3 3 6-6.5" : "M4 8h8"} />
      </svg>
      <span className="sc-memnote__label">
        <span>
          <span>{words}</span>
        </span>
      </span>
    </>
  );
  return onOpen ? (
    <button type="button" {...props} onClick={onOpen}>
      {body}
    </button>
  ) : (
    <span {...props}>{body}</span>
  );
}
