"use client";

// The conversation list: search, groups, a pin, a rename, a status, a delete.
//
//   <ThreadList />                              inside an <AgentProvider> with a threadStore
//   <ThreadListView threads={...} onOpen={...} />   for a host that keeps its own list (its own API, its own store)
//
// A row has no hard-coded states. Which statuses exist is a registry (`createThreadStatuses`): the kit's own (running,
// unread, archived) and whatever the host adds. A status the host assigns is stored on the thread and picked from the row's
// menu; a derived one (running, unread, or the host's own) is computed and only shown. The list asks the registry, so
// a host that wants "Waiting for client" and "In review" passes two objects and gets the menu, the chip, the filter and the
// grouping.
//
// Which actions a row offers follows the handlers given: no `onRename`, no Rename.

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import {
  createThreadStatuses,
  filterThreads,
  groupThreads,
  sortThreads,
  type ThreadMeta,
  type ThreadSort,
  type ThreadStatus,
  type ThreadStatusSet,
} from "@supersolutions/super-harness-core";
import { useThreadList } from "@supersolutions/super-chat-react";
import { useLabels, type ThreadListLabels } from "./labels.js";

const PIN = "M6 2.5h4M6.75 2.5v4L4.5 9h7L9.25 6.5v-4M8 9v4.5";
const SEARCH = "M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.5 10.5L14 14";
const CLOSE = "M4 4l8 8M12 4l-8 8";
const CHECK = "M3.5 8.5l3 3 6-7";
const PLUS = "M8 3v10M3 8h10";

const Glyph = ({ d, size = 14 }: { d: string; size?: number }) => (
  <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);

const Dots = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden>
    <circle cx="3.5" cy="8" r="1.25" />
    <circle cx="8" cy="8" r="1.25" />
    <circle cx="12.5" cy="8" r="1.25" />
  </svg>
);

export type ThreadListViewProps = {
  threads: readonly ThreadMeta[];
  /** The thread that is open. */
  activeId?: string;
  /** Ids of threads with a run in flight, for the running status. */
  running?: ReadonlySet<string> | readonly string[];
  /**
   * Statuses to add to the kit's (running, unread, archived); one with a built-in's id replaces it. Or a set made with
   * `createThreadStatuses`, when the host wants the same registry elsewhere (a filter in its toolbar).
   */
  statuses?: ThreadStatusSet | readonly ThreadStatus[];
  /** With `statuses` as a list: built-in ids to leave out. */
  omitStatuses?: readonly string[];
  /** `date` (default): pinned, then today, yesterday … `status`: pinned, then one group per status. `none`: one flat list. */
  groupBy?: "none" | "date" | "status";
  sort?: ThreadSort;
  /** Show the search box. Default true. */
  search?: boolean;
  /** Controlled search text. Without it the box keeps its own. */
  query?: string;
  onQueryChange?: (query: string) => void;
  /** Replaces the title match, for a host that searched the messages already. */
  match?: (thread: ThreadMeta, query: string) => boolean;
  /** Show the strip that narrows the list by status. Default true; it appears only while some thread is in a status. */
  statusFilter?: boolean;
  onOpen?: (id: string) => void;
  /** Each handler may return a promise; a rejection puts the row back and shows `labels.threads.failed`. */
  onRename?: (id: string, title: string) => void | Promise<void>;
  onPin?: (id: string, pinned: boolean) => void | Promise<void>;
  /** `null` clears the status. */
  onSetStatus?: (id: string, status: string | null) => void | Promise<void>;
  onDelete?: (id: string) => void | Promise<void>;
  /** Adds a "New chat" button above the list. */
  onNew?: () => void;
  /** Extra content after a row's title (a count, a model name). */
  renderMeta?: (thread: ThreadMeta) => ReactNode;
  /** The moment to group by; default now. */
  now?: number;
  className?: string;
};

const asSet = (statuses: ThreadListViewProps["statuses"], omit?: readonly string[]): ThreadStatusSet =>
  statuses && "assignable" in statuses ? statuses : createThreadStatuses(statuses ?? [], { omit });

function useOutsideClose(open: boolean, close: () => void, ref: { current: HTMLElement | null }) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, close, ref]);
}

export function ThreadListView(props: ThreadListViewProps) {
  const { threads, activeId, groupBy = "date", sort, onOpen, onRename, onPin, onSetStatus, onDelete, onNew, renderMeta } = props;
  const L = useLabels().threads;
  const statuses = useMemo(() => asSet(props.statuses, props.omitStatuses), [props.statuses, props.omitStatuses]);
  const running = props.running;
  const now = props.now ?? Date.now();
  const ctx = useMemo(() => ({ running: running instanceof Set ? running : new Set(running ?? []), now }), [running, now]);

  const [ownQuery, setOwnQuery] = useState("");
  const query = props.query ?? ownQuery;
  const setQuery = (q: string) => {
    if (props.query === undefined) setOwnQuery(q);
    props.onQueryChange?.(q);
  };
  const [filter, setFilter] = useState<string | undefined>(undefined);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [problem, setProblem] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);

  const run = async (fn: () => void | Promise<void>) => {
    setProblem(false);
    try {
      await fn();
    } catch {
      setProblem(true);
    }
  };

  // The strip: only statuses some thread is in, in registry order.
  const chips = useMemo(
    () =>
      statuses.all
        .map((s) => ({ status: s, count: threads.filter((t) => ((s.kind ?? "assigned") === "derived" ? statuses.derivedFor(t, ctx).includes(s) : t.status === s.id)).length }))
        .filter((c) => c.count > 0),
    [statuses, threads, ctx],
  );
  const activeFilter = filter && chips.some((c) => c.status.id === filter) ? filter : undefined;

  const shown = useMemo(() => {
    const found = filterThreads(threads, statuses, { query, status: activeFilter, match: props.match }, ctx);
    return sortThreads(found, { pinnedFirst: true, ...sort });
  }, [threads, statuses, query, activeFilter, props.match, ctx, sort]);
  const groups = useMemo(() => groupThreads(shown, groupBy, statuses, now), [shown, groupBy, statuses, now]);

  const wordsFor = (s: ThreadStatus) => L.status[s.id] ?? s.label;
  const groupName = (id: string) => L.group[id] ?? (statuses.get(id) ? wordsFor(statuses.get(id)!) : id);

  const onListKey = (e: ReactKeyboardEvent<HTMLUListElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const target = e.target as HTMLElement;
    if (!target.hasAttribute("data-sc-thread-open")) return;
    const all = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-sc-thread-open]") ?? [])];
    const at = all.indexOf(target);
    const next = all[at + (e.key === "ArrowDown" ? 1 : -1)];
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };

  const showSearch = props.search !== false;
  const showChips = props.statusFilter !== false && chips.length > 0;

  return (
    <div className={["sc-threads", props.className].filter(Boolean).join(" ")}>
      {(onNew || showSearch) && (
        <div className="sc-threads__head">
          {onNew && (
            <button type="button" className="sc-btn sc-btn--sm sc-threads__new" onClick={onNew}>
              <Glyph d={PLUS} />
              {L.newThread}
            </button>
          )}
          {showSearch && (
            <div className="sc-threads__search">
              <span className="sc-threads__searchicon">
                <Glyph d={SEARCH} />
              </span>
              <input
                type="search"
                className="sc-threads__searchinput"
                value={query}
                placeholder={L.search}
                aria-label={L.search}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button type="button" className="sc-threads__clear" aria-label={L.clearSearch} onClick={() => setQuery("")}>
                  <Glyph d={CLOSE} size={12} />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {showChips && (
        <div className="sc-threads__filters" role="group" aria-label={L.filter}>
          <button type="button" className="sc-threads__chip" aria-pressed={activeFilter === undefined} onClick={() => setFilter(undefined)}>
            {L.filterAll}
          </button>
          {chips.map(({ status, count }) => (
            <button
              key={status.id}
              type="button"
              className={`sc-threads__chip sc-threads__chip--${status.tone ?? "neutral"}`}
              aria-pressed={activeFilter === status.id}
              onClick={() => setFilter(activeFilter === status.id ? undefined : status.id)}
            >
              {wordsFor(status)}
              <span className="sc-threads__count">{count}</span>
            </button>
          ))}
        </div>
      )}

      {problem && (
        <p role="alert" className="sc-threads__problem">
          {L.failed}
        </p>
      )}

      {groups.length === 0 ? (
        <p className="sc-threads__empty">{threads.length === 0 ? L.empty : L.noMatch}</p>
      ) : (
        <ul className="sc-threads__list" role="list" aria-label={L.list} ref={listRef} onKeyDown={onListKey}>
          {groups.map((g) => (
            <li key={g.id} className="sc-threads__group">
              {groupBy !== "none" && <h3 className="sc-threads__groupname">{groupName(g.id)}</h3>}
              <ul role="list" className="sc-threads__rows">
                {g.items.map((t) => (
                  <ThreadRow
                    key={t.id}
                    thread={t}
                    statuses={statuses}
                    ctx={ctx}
                    labels={L}
                    wordsFor={wordsFor}
                    active={t.id === activeId}
                    menuOpen={menuId === t.id}
                    renaming={renamingId === t.id}
                    confirming={confirmId === t.id}
                    setMenu={(open) => setMenuId(open ? t.id : null)}
                    setRenaming={(on) => setRenamingId(on ? t.id : null)}
                    setConfirming={(on) => setConfirmId(on ? t.id : null)}
                    onOpen={onOpen}
                    onRename={onRename && ((title) => run(() => onRename(t.id, title)))}
                    onPin={onPin && ((on) => run(() => onPin(t.id, on)))}
                    onSetStatus={onSetStatus && ((s) => run(() => onSetStatus(t.id, s)))}
                    onDelete={onDelete && (() => run(() => onDelete(t.id)))}
                    meta={renderMeta?.(t)}
                  />
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type RowProps = {
  thread: ThreadMeta;
  statuses: ThreadStatusSet;
  ctx: { running: ReadonlySet<string>; now: number };
  labels: ThreadListLabels;
  wordsFor: (s: ThreadStatus) => string;
  active: boolean;
  menuOpen: boolean;
  renaming: boolean;
  confirming: boolean;
  setMenu: (open: boolean) => void;
  setRenaming: (on: boolean) => void;
  setConfirming: (on: boolean) => void;
  onOpen?: (id: string) => void;
  onRename?: (title: string) => void;
  onPin?: (pinned: boolean) => void;
  onSetStatus?: (status: string | null) => void;
  onDelete?: () => void;
  meta?: ReactNode;
};

function ThreadRow(p: RowProps) {
  const { thread: t, labels: L } = p;
  const title = t.title || L.untitled;
  const menuId = useId();
  const box = useRef<HTMLLIElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const renameDone = useRef(false);
  const pinned = t.pinnedAt != null;
  const assigned = p.statuses.assignedOf(t);
  const derived = p.statuses.derivedFor(t, p.ctx);
  const picks = p.statuses.assignable;
  const hasMenu = Boolean(p.onPin || p.onRename || (p.onSetStatus && picks.length) || p.onDelete);

  useOutsideClose(p.menuOpen, () => p.setMenu(false), box);
  // Opening the menu puts the focus on its first entry; closing it hands the focus back to the button that opened it.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (p.menuOpen) menu.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    else if (wasOpen.current) trigger.current?.focus({ preventScroll: true });
    wasOpen.current = p.menuOpen;
  }, [p.menuOpen]);

  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      p.setMenu(false);
      return;
    }
    if (e.key === "Tab") {
      p.setMenu(false);
      return;
    }
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      e.preventDefault();
      items[(i + items.length) % items.length]?.focus();
    };
    if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
  };

  if (p.renaming) {
    const finish = (value: string) => {
      if (renameDone.current) return;
      renameDone.current = true;
      p.setRenaming(false);
      const next = value.trim();
      if (next && next !== t.title) p.onRename?.(next);
    };
    return (
      <li className="sc-threads__item sc-threads__item--editing" ref={box}>
        <input
          className="sc-threads__rename"
          autoFocus
          defaultValue={t.title ?? ""}
          aria-label={L.renameField}
          maxLength={200}
          onFocus={(e) => {
            renameDone.current = false;
            e.currentTarget.select();
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              renameDone.current = true;
              p.setRenaming(false);
            } else if (e.key === "Enter" && !e.nativeEvent.isComposing) finish(e.currentTarget.value);
          }}
          onBlur={(e) => finish(e.currentTarget.value)}
        />
      </li>
    );
  }

  if (p.confirming) {
    return (
      <li className="sc-threads__item sc-threads__item--confirm" ref={box}>
        <div role="group" aria-label={L.confirmRemove(title)} className="sc-threads__confirm">
          <span className="sc-threads__confirmtext">{L.confirmRemove(title)}</span>
          <button
            type="button"
            className="sc-btn sc-btn--sm sc-btn--danger"
            autoFocus
            onClick={() => {
              p.setConfirming(false);
              p.onDelete?.();
            }}
          >
            {L.confirmYes}
          </button>
          <button type="button" className="sc-btn sc-btn--sm sc-btn--ghost" onClick={() => p.setConfirming(false)}>
            {L.confirmNo}
          </button>
        </div>
      </li>
    );
  }

  return (
    <li className={`sc-threads__item${p.active ? " sc-threads__item--active" : ""}${p.menuOpen ? " sc-threads__item--menu" : ""}`} ref={box}>
      <button
        type="button"
        className="sc-threads__open"
        data-sc-thread-open=""
        aria-current={p.active ? "true" : undefined}
        title={title}
        onClick={() => p.onOpen?.(t.id)}
      >
        <span className="sc-threads__title">{title}</span>
        {p.meta}
        <span className="sc-threads__badges">
          {pinned && (
            <span className="sc-threads__pin" role="img" aria-label={L.pinned} title={L.pinned}>
              <Glyph d={PIN} size={12} />
            </span>
          )}
          {derived.map((s) => (
            <span
              key={s.id}
              className={`sc-threads__dot sc-threads__dot--${s.tone ?? "neutral"}${s.live ? " sc-threads__dot--live" : ""}`}
              role="img"
              aria-label={p.wordsFor(s)}
              title={p.wordsFor(s)}
              data-status={s.id}
            />
          ))}
          {assigned && (
            <span className={`sc-threads__status sc-threads__status--${assigned.tone ?? "neutral"}`} data-status={assigned.id}>
              {p.wordsFor(assigned)}
            </span>
          )}
        </span>
      </button>
      {hasMenu && (
        <button
          type="button"
          ref={trigger}
          className="sc-threads__more"
          aria-label={L.options(title)}
          aria-haspopup="menu"
          aria-expanded={p.menuOpen}
          aria-controls={p.menuOpen ? menuId : undefined}
          onClick={() => p.setMenu(!p.menuOpen)}
        >
          <Dots />
        </button>
      )}
      {p.menuOpen && (
        <div id={menuId} role="menu" aria-label={L.options(title)} className="sc-threads__menu" ref={menu} onKeyDown={onMenuKey}>
          {p.onPin && (
            <button
              type="button"
              role="menuitem"
              className="sc-threads__menuitem"
              onClick={() => {
                p.setMenu(false);
                p.onPin?.(!pinned);
              }}
            >
              <Glyph d={PIN} />
              {pinned ? L.unpin : L.pin}
            </button>
          )}
          {p.onRename && (
            <button
              type="button"
              role="menuitem"
              className="sc-threads__menuitem"
              onClick={() => {
                p.setMenu(false);
                p.setRenaming(true);
              }}
            >
              {L.rename}
            </button>
          )}
          {p.onSetStatus && picks.length > 0 && (
            <div role="group" aria-label={L.setStatus} className="sc-threads__menugroup">
              <div className="sc-threads__menuheading" aria-hidden>
                {L.setStatus}
              </div>
              {picks.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={t.status === s.id}
                  className="sc-threads__menuitem"
                  onClick={() => {
                    p.setMenu(false);
                    p.onSetStatus?.(t.status === s.id ? null : s.id);
                  }}
                >
                  <span className={`sc-threads__swatch sc-threads__swatch--${s.tone ?? "neutral"}`} aria-hidden />
                  {p.wordsFor(s)}
                  {t.status === s.id && <span className="sc-threads__tick"><Glyph d={CHECK} /></span>}
                </button>
              ))}
              {t.status && (
                <button
                  type="button"
                  role="menuitem"
                  className="sc-threads__menuitem"
                  onClick={() => {
                    p.setMenu(false);
                    p.onSetStatus?.(null);
                  }}
                >
                  <span className="sc-threads__swatch" aria-hidden />
                  {L.noStatus}
                </button>
              )}
            </div>
          )}
          {p.onDelete && (
            <button
              type="button"
              role="menuitem"
              className="sc-threads__menuitem sc-threads__menuitem--danger"
              onClick={() => {
                p.setMenu(false);
                p.setConfirming(true);
              }}
            >
              {L.remove}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

export type ThreadListProps = Omit<ThreadListViewProps, "threads" | "activeId" | "running" | "onRename" | "onPin" | "onSetStatus" | "onDelete" | "onNew"> & {
  /** Which actions the list offers. All on by default. */
  actions?: { rename?: boolean; pin?: boolean; status?: boolean; remove?: boolean; create?: boolean };
  /** Called after a new thread is started from the list's button. */
  onNew?: () => void;
};

/**
 * The list over the stored threads of the nearest `AgentProvider` (`useThreadList`): opening a row opens that thread, and the
 * row actions change the stored thread's metadata through the client. Needs a `threadStore` on the client; without one the
 * list is empty.
 */
export function ThreadList({ actions, onOpen, onNew, ...rest }: ThreadListProps) {
  const list = useThreadList();
  const on = { rename: true, pin: true, status: true, remove: true, create: true, ...actions };
  return (
    <ThreadListView
      {...rest}
      threads={list.threads}
      activeId={list.activeId}
      running={list.running}
      onOpen={(id) => {
        void list.open(id).then((opened) => opened && onOpen?.(id));
      }}
      onRename={on.rename ? list.rename : undefined}
      onPin={on.pin ? list.pin : undefined}
      onSetStatus={on.status ? list.setStatus : undefined}
      onDelete={on.remove ? list.remove : undefined}
      onNew={
        on.create
          ? () => {
              list.create();
              onNew?.();
            }
          : undefined
      }
    />
  );
}
