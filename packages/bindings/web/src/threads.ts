// The conversation list: search, groups, a pin, a rename, a status, a delete. Which statuses exist is a registry
// (`createThreadStatuses`), and which actions a row offers follows the handlers given.

import { startVisiblePoll, type AgentClient } from "@supersolutions/super-chat-client";
import {
  applyMetaPatch,
  createThreadStatuses,
  filterThreads,
  groupThreads,
  sortThreads,
  type ThreadMeta,
  type ThreadMetaPatch,
  type ThreadSort,
  type ThreadStatus,
  type ThreadStatusSet,
} from "@supersolutions/super-chat-core";
import { enLabels, mergeLabels, type LabelsOverride, type ThreadListLabels } from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "./dom.js";
import { mount, type MountHandle } from "./host.js";

export type MountThreadListOptions = {
  /** List the stored threads of this client, open and change them through it. Needs a `threadStore` on the client. */
  client?: AgentClient;
  /** Or keep the list yourself: these threads, with the handlers below. */
  threads?: readonly ThreadMeta[];
  /** With `threads`: the thread that is open. */
  activeId?: string;
  /** With `threads`: ids of threads with a run in flight. */
  running?: readonly string[];
  /** Statuses to add to the kit's (running, unread, archived), or a set made with `createThreadStatuses`. */
  statuses?: ThreadStatusSet | readonly ThreadStatus[];
  /** With `statuses` as a list: built-in ids to leave out. */
  omitStatuses?: readonly string[];
  /** `date` (default), `status`, or `none`. */
  groupBy?: "none" | "date" | "status";
  sort?: ThreadSort;
  /** Show the search box. Default true. */
  search?: boolean;
  /** Controlled search text. Without it the box keeps its own. */
  query?: string;
  onQueryChange?: (query: string) => void;
  /** Replaces the title match. */
  match?: (thread: ThreadMeta, query: string) => boolean;
  /** The strip that narrows the list by status. Default true. */
  statusFilter?: boolean;
  /** Called when a row is opened; with `client`, after the thread is open. */
  onOpen?: (id: string) => void;
  /** With `threads`. A rejected promise puts the row back and says the change failed. */
  onRename?: (id: string, title: string) => void | Promise<void>;
  onPin?: (id: string, pinned: boolean) => void | Promise<void>;
  /** `null` clears the status. */
  onSetStatus?: (id: string, status: string | null) => void | Promise<void>;
  onDelete?: (id: string) => void | Promise<void>;
  /** With `threads`: draws "New chat". With `client`: called after a new thread is started. */
  onNew?: () => void;
  /** With `client`: which actions the list offers. All on by default. */
  actions?: { rename?: boolean; pin?: boolean; status?: boolean; remove?: boolean; create?: boolean };
  /** Extra words after a row's title. */
  renderMeta?: (thread: ThreadMeta) => string | undefined;
  /** The moment to group by; default now. */
  now?: number;
  labels?: LabelsOverride;
};

const PIN = "M6 2.5h4M6.75 2.5v4L4.5 9h7L9.25 6.5v-4M8 9v4.5";
const SEARCH = "M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.5 10.5L14 14";
const CLOSE = "M4 4l8 8M12 4l-8 8";
const CHECK = "M3.5 8.5l3 3 6-7";
const PLUS = "M8 3v10M3 8h10";

const glyph = (d: string, size = 14): VNode =>
  h("svg", { viewBox: "0 0 16 16", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": true }, h("path", { d }));
const dots = (): VNode =>
  h("svg", { viewBox: "0 0 16 16", width: 16, height: 16, fill: "currentColor", "aria-hidden": true }, ["3.5", "8", "12.5"].map((cx) => h("circle", { cx, cy: "8", r: "1.25" })));

/** What the list shows and does, whoever keeps the threads. */
type Source = {
  threads: readonly ThreadMeta[];
  activeId?: string;
  running: ReadonlySet<string>;
  open?: (id: string) => void;
  rename?: (id: string, title: string) => void | Promise<void>;
  pin?: (id: string, pinned: boolean) => void | Promise<void>;
  setStatus?: (id: string, status: string | null) => void | Promise<void>;
  remove?: (id: string) => void | Promise<void>;
  create?: () => void;
};

type State = {
  query: string;
  filter?: string;
  menu?: string;
  renaming?: string;
  draft: string;
  confirming?: string;
  problem: boolean;
  /** Where the focus goes after the next draw. */
  focus?: "menu" | "rename" | "confirm" | { trigger: string };
  outside?: (event: PointerEvent) => void;
};

type Props = { options: MountThreadListOptions; source: Source; key?: string };

const list = view<Props, State>({
  state: () => ({ query: "", draft: "", problem: false }),
  render: ({ options, source }, state, api): VNode => {
    const L: ThreadListLabels = mergeLabels(enLabels, options.labels ?? {}).threads;
    const given = options.statuses;
    const statuses = given && "assignable" in given ? given : createThreadStatuses(given ?? [], { omit: options.omitStatuses });
    const now = options.now ?? Date.now();
    const ctx = { running: source.running, now };
    const groupBy = options.groupBy ?? "date";
    const query = options.query ?? state.query;
    const setQuery = (next: string) => {
      state.query = next;
      options.onQueryChange?.(next);
      api.redraw();
    };
    const set = (patch: Partial<State>) => {
      Object.assign(state, patch);
      api.redraw();
    };
    const run = async (work: () => void | Promise<void>) => {
      set({ problem: false });
      try {
        await work();
      } catch {
        set({ problem: true });
      }
    };
    const wordsFor = (s: ThreadStatus) => L.status[s.id] ?? s.label;
    const groupName = (id: string) => L.group[id] ?? (statuses.get(id) ? wordsFor(statuses.get(id)!) : id);

    // Only statuses some thread is in, in registry order.
    const chips = statuses.all
      .map((status) => ({
        status,
        count: source.threads.filter((t) => ((status.kind ?? "assigned") === "derived" ? statuses.derivedFor(t, ctx).includes(status) : t.status === status.id)).length,
      }))
      .filter((c) => c.count > 0);
    const filter = state.filter && chips.some((c) => c.status.id === state.filter) ? state.filter : undefined;
    const found = filterThreads(source.threads, statuses, { query, status: filter, match: options.match }, ctx);
    const groups = groupThreads(sortThreads(found, { pinnedFirst: true, ...options.sort }), groupBy, statuses, now);

    const row = (t: ThreadMeta): VNode => {
      const title = t.title || L.untitled;
      const menuId = `${api.id}-menu`;
      if (state.renaming === t.id) {
        const finish = () => {
          if (state.renaming !== t.id) return;
          const next = state.draft.trim();
          set({ renaming: undefined });
          if (next && next !== t.title) void run(() => source.rename!(t.id, next));
        };
        return h(
          "li",
          { key: t.id, class: "sc-threads__item sc-threads__item--editing" },
          h("input", {
            class: "sc-threads__rename",
            value: state.draft,
            "aria-label": L.renameField,
            maxlength: 200,
            onInput: (event: Event) => (state.draft = (event.target as HTMLInputElement).value),
            onKeyDown: (event: KeyboardEvent) => {
              if (event.key === "Escape") set({ renaming: undefined, focus: { trigger: t.id } });
              else if (event.key === "Enter" && !event.isComposing) finish();
            },
            onBlur: finish,
          }),
        );
      }
      if (state.confirming === t.id) {
        return h(
          "li",
          { key: t.id, class: "sc-threads__item sc-threads__item--confirm" },
          h(
            "div",
            { role: "group", "aria-label": L.confirmRemove(title), class: "sc-threads__confirm" },
            h("span", { class: "sc-threads__confirmtext" }, L.confirmRemove(title)),
            h(
              "button",
              {
                type: "button",
                class: "sc-btn sc-btn--sm sc-btn--danger",
                onClick: () => {
                  set({ confirming: undefined });
                  void run(() => source.remove!(t.id));
                },
              },
              L.confirmYes,
            ),
            h("button", { type: "button", class: "sc-btn sc-btn--sm sc-btn--ghost", onClick: () => set({ confirming: undefined, focus: { trigger: t.id } }) }, L.confirmNo),
          ),
        );
      }
      const open = state.menu === t.id;
      const pinned = t.pinnedAt != null;
      const assigned = statuses.assignedOf(t);
      const picks = statuses.assignable;
      const hasMenu = Boolean(source.pin || source.rename || (source.setStatus && picks.length) || source.remove);
      const close = () => set({ menu: undefined, focus: { trigger: t.id } });
      const choose = (work: () => void | Promise<void>) => () => {
        close();
        void run(work);
      };
      const item = (props: Record<string, unknown>, ...children: (VNode | string | null)[]) => h("button", { type: "button", role: "menuitem", class: "sc-threads__menuitem", ...props }, ...children);
      const onMenuKey = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          return close();
        }
        if (event.key === "Tab") return set({ menu: undefined });
        const items = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role^="menuitem"]')];
        const at = items.indexOf(document.activeElement as HTMLElement);
        const to = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : undefined;
        if (to === undefined) return;
        event.preventDefault();
        items[(to + items.length) % items.length]?.focus();
      };
      const meta = options.renderMeta?.(t);
      return h(
        "li",
        { key: t.id, class: `sc-threads__item${t.id === source.activeId ? " sc-threads__item--active" : ""}${open ? " sc-threads__item--menu" : ""}` },
        h(
          "button",
          { type: "button", class: "sc-threads__open", "data-sc-thread-open": "", "aria-current": t.id === source.activeId ? "true" : undefined, title, onClick: () => source.open?.(t.id) },
          h("span", { class: "sc-threads__title" }, title),
          meta ? h("span", { class: "sc-muted" }, meta) : null,
          h(
            "span",
            { class: "sc-threads__badges" },
            pinned ? h("span", { class: "sc-threads__pin", role: "img", "aria-label": L.pinned, title: L.pinned }, glyph(PIN, 12)) : null,
            statuses.derivedFor(t, ctx).map((s) =>
              h("span", {
                key: s.id,
                class: `sc-threads__dot sc-threads__dot--${s.tone ?? "neutral"}${s.live ? " sc-threads__dot--live" : ""}`,
                role: "img",
                "aria-label": wordsFor(s),
                title: wordsFor(s),
                "data-status": s.id,
              }),
            ),
            assigned ? h("span", { class: `sc-threads__status sc-threads__status--${assigned.tone ?? "neutral"}`, "data-status": assigned.id }, wordsFor(assigned)) : null,
          ),
        ),
        hasMenu
          ? h(
              "button",
              {
                type: "button",
                class: "sc-threads__more",
                "data-thread": t.id,
                "aria-label": L.options(title),
                "aria-haspopup": "menu",
                "aria-expanded": open,
                "aria-controls": open ? menuId : undefined,
                onClick: () => set({ menu: open ? undefined : t.id, focus: open ? undefined : "menu" }),
              },
              dots(),
            )
          : null,
        open
          ? h(
              "div",
              { id: menuId, role: "menu", "aria-label": L.options(title), class: "sc-threads__menu", onKeyDown: onMenuKey },
              source.pin ? item({ onClick: choose(() => source.pin!(t.id, !pinned)) }, glyph(PIN), pinned ? L.unpin : L.pin) : null,
              source.rename ? item({ onClick: () => set({ menu: undefined, renaming: t.id, draft: t.title ?? "", focus: "rename" }) }, L.rename) : null,
              source.setStatus && picks.length
                ? h(
                    "div",
                    { role: "group", "aria-label": L.setStatus, class: "sc-threads__menugroup" },
                    h("div", { class: "sc-threads__menuheading", "aria-hidden": true }, L.setStatus),
                    picks.map((s) =>
                      item(
                        { key: s.id, role: "menuitemradio", "aria-checked": t.status === s.id, onClick: choose(() => source.setStatus!(t.id, t.status === s.id ? null : s.id)) },
                        h("span", { class: `sc-threads__swatch sc-threads__swatch--${s.tone ?? "neutral"}`, "aria-hidden": true }),
                        wordsFor(s),
                        t.status === s.id ? h("span", { class: "sc-threads__tick" }, glyph(CHECK)) : null,
                      ),
                    ),
                    t.status ? item({ onClick: choose(() => source.setStatus!(t.id, null)) }, h("span", { class: "sc-threads__swatch", "aria-hidden": true }), L.noStatus) : null,
                  )
                : null,
              source.remove ? item({ class: "sc-threads__menuitem sc-threads__menuitem--danger", onClick: () => set({ menu: undefined, confirming: t.id, focus: "confirm" }) }, L.remove) : null,
            )
          : null,
      );
    };

    const showSearch = options.search !== false;
    return h(
      "div",
      { class: "sc-threads" },
      source.create || showSearch
        ? h(
            "div",
            { key: "head", class: "sc-threads__head" },
            source.create ? h("button", { type: "button", class: "sc-btn sc-btn--sm sc-threads__new", onClick: source.create }, glyph(PLUS), L.newThread) : null,
            showSearch
              ? h(
                  "div",
                  { class: "sc-threads__search" },
                  h("span", { class: "sc-threads__searchicon" }, glyph(SEARCH)),
                  h("input", {
                    type: "search",
                    class: "sc-threads__searchinput",
                    value: query,
                    placeholder: L.search,
                    "aria-label": L.search,
                    onInput: (event: Event) => setQuery((event.target as HTMLInputElement).value),
                  }),
                  query ? h("button", { type: "button", class: "sc-threads__clear", "aria-label": L.clearSearch, onClick: () => setQuery("") }, glyph(CLOSE, 12)) : null,
                )
              : null,
          )
        : null,
      options.statusFilter !== false && chips.length
        ? h(
            "div",
            { key: "filters", class: "sc-threads__filters", role: "group", "aria-label": L.filter },
            h("button", { type: "button", class: "sc-threads__chip", "aria-pressed": filter === undefined, onClick: () => set({ filter: undefined }) }, L.filterAll),
            chips.map(({ status, count }) =>
              h(
                "button",
                {
                  key: status.id,
                  type: "button",
                  class: `sc-threads__chip sc-threads__chip--${status.tone ?? "neutral"}`,
                  "aria-pressed": filter === status.id,
                  onClick: () => set({ filter: filter === status.id ? undefined : status.id }),
                },
                wordsFor(status),
                h("span", { class: "sc-threads__count" }, count),
              ),
            ),
          )
        : null,
      state.problem ? h("p", { key: "problem", role: "alert", class: "sc-threads__problem" }, L.failed) : null,
      groups.length === 0
        ? h("p", { key: "empty", class: "sc-threads__empty" }, source.threads.length === 0 ? L.empty : L.noMatch)
        : h(
            "ul",
            {
              key: "list",
              class: "sc-threads__list",
              role: "list",
              "aria-label": L.list,
              onKeyDown: (event: KeyboardEvent) => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                const target = event.target as HTMLElement;
                if (!target.hasAttribute("data-sc-thread-open")) return;
                const all = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[data-sc-thread-open]")];
                const next = all[all.indexOf(target) + (event.key === "ArrowDown" ? 1 : -1)];
                if (!next) return;
                event.preventDefault();
                next.focus();
              },
            },
            groups.map((group) =>
              h(
                "li",
                { key: group.id, class: "sc-threads__group" },
                groupBy !== "none" ? h("h3", { class: "sc-threads__groupname" }, groupName(group.id)) : null,
                h("ul", { role: "list", class: "sc-threads__rows" }, group.items.map(row)),
              ),
            ),
          ),
    );
  },
  effect: (el, _props, state, api) => {
    // A press outside the open menu closes it.
    if (state.menu && !state.outside) {
      state.outside = (event) => {
        if ((event.target as Element | null)?.closest?.(".sc-threads__item--menu") && el.contains(event.target as Node)) return;
        state.menu = undefined;
        api.redraw();
      };
      document.addEventListener("pointerdown", state.outside);
    } else if (!state.menu && state.outside) {
      document.removeEventListener("pointerdown", state.outside);
      state.outside = undefined;
    }
    const focus = state.focus;
    state.focus = undefined;
    if (focus === "menu") el.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    else if (focus === "rename") el.querySelector<HTMLInputElement>(".sc-threads__rename")?.select();
    else if (focus === "confirm") el.querySelector<HTMLElement>(".sc-threads__confirm .sc-btn--danger")?.focus();
    else if (focus) {
      const triggers = [...el.querySelectorAll<HTMLElement>(".sc-threads__more")];
      triggers.find((b) => b.dataset.thread === focus.trigger)?.focus({ preventScroll: true });
    }
  },
  destroy: (state) => {
    if (state.outside) document.removeEventListener("pointerdown", state.outside);
  },
});

/** A list read can finish after a later one: only the newest answer is kept. */
function newestOnly<T>(read: () => Promise<T>): () => Promise<T | undefined> {
  let latest = 0;
  return async () => {
    const mine = ++latest;
    const value = await read();
    return mine === latest ? value : undefined;
  };
}

/** The stored threads of a client, and the changes the list makes to them. */
function followThreads(client: AgentClient, redraw: () => void) {
  let threads: readonly ThreadMeta[] = [];
  let gone = false;
  const read = newestOnly(async () => (await client.getConfig().threadStore?.list()) ?? []);
  const refresh = async () => {
    const found = await read();
    if (found && !gone) {
      threads = found;
      redraw();
    }
  };
  // A store that fails to list leaves the list as it was.
  const quietly = () => void refresh().catch(() => {});
  let seen = "";
  const stopStore = client.store.subscribe(() => {
    const { id, status } = client.store.get();
    // A finished turn is when the client saves; the states on the way there change nothing that was saved.
    if (status === "running" || status === "awaiting-user") return redraw();
    if (`${id}:${status}` === seen) return;
    seen = `${id}:${status}`;
    redraw();
    quietly();
  });
  const stopPoll = startVisiblePoll({ run: refresh, minGapMs: 10_000 });
  quietly();

  /** Show the change now, then let the store say what is true. */
  const change = async (id: string, patch: ThreadMetaPatch) => {
    threads = threads.map((t) => (t.id === id ? applyMetaPatch(t, patch) : t));
    redraw();
    try {
      await client.updateThreadMeta(id, patch);
    } finally {
      await refresh().catch(() => {});
    }
  };

  return {
    source(options: MountThreadListOptions): Source {
      const state = client.store.get();
      const on = { rename: true, pin: true, status: true, remove: true, create: true, ...options.actions };
      return {
        threads,
        activeId: state.id,
        running: new Set(state.status === "running" ? [state.id] : []),
        open: (id) => void client.openThread(id).then((opened) => opened && options.onOpen?.(id)),
        rename: on.rename ? (id, title) => change(id, { title }) : undefined,
        pin: on.pin ? (id, pinned) => change(id, { pinnedAt: pinned ? Date.now() : null }) : undefined,
        setStatus: on.status ? (id, status) => change(id, { status }) : undefined,
        remove: on.remove
          ? async (id) => {
              await client.getConfig().threadStore?.remove(id);
              if (id === client.store.get().id) client.newThread();
              await refresh();
            }
          : undefined,
        create: on.create
          ? () => {
              client.newThread();
              options.onNew?.();
            }
          : undefined,
      };
    },
    stop() {
      gone = true;
      stopStore();
      stopPoll();
    },
  };
}

export function mountThreadList(container: HTMLElement, options: MountThreadListOptions): MountHandle<MountThreadListOptions> {
  return mount(container, options, (redraw) => {
    let stored: ReturnType<typeof followThreads> | undefined;
    return {
      class: "sc-threadshost",
      follow: ({ client, threads }) => {
        if (!client || threads) return;
        stored = followThreads(client, redraw);
        return () => {
          stored?.stop();
          stored = undefined;
        };
      },
      changed: (before, after) => before.client !== after.client || Boolean(before.threads) !== Boolean(after.threads),
      draw: (current) =>
        list({
          key: "list",
          options: current,
          source: stored
            ? stored.source(current)
            : {
                threads: current.threads ?? [],
                activeId: current.activeId,
                running: new Set(current.running ?? []),
                open: current.onOpen,
                rename: current.onRename,
                pin: current.onPin,
                setStatus: current.onSetStatus,
                remove: current.onDelete,
                create: current.onNew,
              },
        }),
    };
  });
}
