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

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ContentPart, MemoryEntry, MemoryStore } from "@supersolutions/super-chat-core";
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
    () => (isManager(source) ? source : createMemoryManager(source, { vars: options.vars })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [source, varsKey],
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

/** A bookmark: something kept. Used by the conversation's note. */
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
};

/**
 * The default memory screen. It fills its container's width; give it the height of the drawer or
 * sheet it sits in and the list scrolls.
 */
export function MemoryPanel({ store, vars, focusKey, onClose, className }: MemoryPanelProps) {
  const labels = useLabels();
  const memory = useMemoryManager(store, { vars });
  const [editing, setEditing] = useState<string | null>(null);

  // Opened again (or opened from a note): show what the store holds now, for a store that cannot say it changed.
  useEffect(() => {
    void memory.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusKey]);

  const { entries, status, failure, removed } = memory;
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

      {removed ? (
        <div className="sc-memory__undo" role="status">
          <span>{removed.kind === "all" ? labels.memoryCleared(removed.entries.length) : labels.memoryDeleted}</span>
          <button type="button" className="sc-btn sc-btn--sm" onClick={() => void memory.undo()}>
            {labels.memoryUndo}
          </button>
        </div>
      ) : null}
      {failure ? (
        <p className="sc-memory__failure" role="alert">
          {labels.memoryFailed(failure)}
          {failure === "load" ? (
            <button type="button" className="sc-btn sc-btn--ghost sc-btn--sm" onClick={() => void memory.refresh()}>
              {labels.retry}
            </button>
          ) : null}
        </p>
      ) : null}

      {status === "ready" && !entries.length ? <p className="sc-memory__empty sc-muted">{labels.memoryEmpty}</p> : null}
      {entries.length ? (
        <ul className="sc-memory__list">
          {entries.map((entry) => (
            <MemoryRow
              key={entry.key}
              entry={entry}
              focused={entry.key === focusKey}
              editing={editing === entry.key}
              onEdit={() => setEditing(entry.key)}
              onCancel={() => setEditing(null)}
              onSave={(value) => {
                setEditing(null);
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
  focused,
  editing,
  onEdit,
  onCancel,
  onSave,
  onDelete,
}: {
  entry: MemoryEntry;
  focused: boolean;
  editing: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onSave: (value: string) => void;
  onDelete: () => void;
}) {
  const labels = useLabels();
  const [draft, setDraft] = useState(entry.value);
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

  return (
    <li ref={row} className={`sc-memory__item${focused ? " sc-memory__item--focus" : ""}${editing ? " sc-memory__item--editing" : ""}`}>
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
    </li>
  );
}

/**
 * What a turn did to memory, beside its answer: "Remembered" when it saved a fact, "Forgot" when it
 * removed one. With `onOpen` each note is a button that opens the memory screen at that fact.
 */
export function MemoryNotes({ parts, onOpen }: { parts: readonly ContentPart[]; onOpen?: (key: string) => void }) {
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
      {groups.map(({ type, notes: group }) => {
        const words = type === "remembered" ? labels.memoryRemembered : labels.memoryForgot;
        const detail = group.map((n) => (n.type === "remembered" ? n.value : n.key)).join("\n");
        const body = (
          <>
            <MemoryIcon /> {words}
          </>
        );
        return onOpen ? (
          <button key={type} type="button" className={`sc-memnote sc-memnote--${type}`} title={detail} onClick={() => onOpen(group[0]!.key)}>
            {body}
          </button>
        ) : (
          <span key={type} className={`sc-memnote sc-memnote--${type}`} title={detail}>
            {body}
          </span>
        );
      })}
    </div>
  );
}
