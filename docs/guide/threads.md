# A thread list with statuses you define

`ThreadList` is the list of a person's conversations: search, pin, rename, delete, a status on each row, filter chips and grouping. It is built on the thread store you already pass to `AgentClient`, and it does not fix what a status is. **Statuses are a registry**: the kit brings three (`running`, `unread`, `archived`), and a host adds its own, replaces a built-in one or leaves one out.

Live: the playground's **Thread list** page (`/threads`), no API key.

```tsx
import { ThreadList } from "@supersolutions/super-chat-ui";

<AgentProvider client={client}>
  <ThreadList />
</AgentProvider>;
```

With no props it shows the list, newest first by day, with search, the row menu and the status chips. Every action is on by default; `actions={{ remove: false }}` turns one off.

## Two kinds of status

| kind | who sets it | stored | example |
| --- | --- | --- | --- |
| `assigned` | a person, from the row menu | yes, as `meta.status` | `archived`, "Waiting for client", "Done" |
| `derived` | a rule of yours, `test(thread, ctx)` | never | `running`, `unread`, "Stale" |

A derived status is computed from what the thread already says, so it can never be out of date. A stored status that no longer exists in the registry (a host removed it) still shows, under its own id, in a neutral tone, and can be cleared.

```tsx
import type { ThreadStatus } from "@supersolutions/super-harness-core";

const statuses: ThreadStatus[] = [
  { id: "waiting", label: "Waiting for client", tone: "warning" },
  { id: "done", label: "Done", tone: "success" },
  // computed, shown as a dot, never stored
  { id: "stale", label: "Stale", kind: "derived", test: (t, ctx) => ctx.now - t.updatedAt > 7 * 864e5 && !t.status },
  // replace a built-in by id
  { id: "archived", label: "Closed", hidden: true },
];

<ThreadList statuses={statuses} omitStatuses={["unread"]} />;
```

A status has `id`, `label`, `tone` (`neutral | info | success | warning | danger`), `kind`, `hidden` (kept out of the list until its chip is chosen, as `archived` is), `live` (a pulsing dot, as `running` is) and, when derived, `test`. A predicate that throws counts as false; an entry with no id is skipped. The labels of the built-ins come from `Labels.threads.status`; yours carry their own `label`.

`createThreadStatuses(extra, { omit })` builds the same set outside React, and `filterThreads`, `sortThreads` and `groupThreads` are the pure functions the list is made of, for a host that draws its own rows.

## What is kept on a thread

`ThreadMeta` gains four optional fields, so a store written before them still reads:

| field | meaning |
| --- | --- |
| `pinnedAt` | when pinned; the latest pin is on top |
| `status` | the assigned status id |
| `readAt` | when the person last looked; the thread is **unread** when `readAt < updatedAt` |
| `titleLocked` | set by a rename, so the title is not re-derived from the first message again |

Saving the open thread sets `readAt`; a result that arrives while the person is elsewhere does not, so the row shows the unread dot until they open it. A thread with no `readAt` reads as read, so an old store does not light up all at once.

## What a store must do

`save`, `load`, `list` and `remove` are unchanged. Changing only metadata (a pin, a rename) is a fifth, **optional** call, `updateMeta(id, patch)`. Without it the kit loads the thread, applies the patch and saves it, which is correct but moves the whole body for a one-field change.

`createRestThreadStore({ url, metaPatch: true })` turns the fifth call on: `PATCH {url}/{id}` with a body like `{ "pinnedAt": 1735000000000 }` or `{ "status": null }` (`null` clears), answering the new `ThreadMeta`, or 404 when the thread is gone. It is **off by default**, so a backend with the four calls keeps working. `applyMetaPatch(meta, patch)` is the one rule for a server to apply (trims a title to 200 characters, locks it, treats `null` as clear); the playground's `/api/threads` route shows it.

## Pieces

- `ThreadList`: the list wired to `useThreadList()`. Props: `statuses`, `omitStatuses`, `groupBy` (`"date" | "status" | "none"`), `sort`, `statusFilter`, `renderMeta`, `actions`, `onOpen`.
- `ThreadListView`: the same list with no client in it. It takes `threads` and handlers (`onOpen`, `onRename`, `onPin`, `onSetStatus`, `onDelete`, `onNew`); an action is drawn only when its handler is given.
- `useThreadList()` (react) also returns `running`, `rename`, `pin`, `setStatus` and `markRead`. Each updates the list at once and tells the store. It also reads the store again when the person comes back to the page (at most every 10 s).
- `startVisiblePoll({ run, everyMs?, minGapMs?, onError? })` (client) is the piece under that, for your own data: on return, and on an interval only while the page is visible.
- Words: `Labels.threads` (English and zh-TW), overridden with `LabelsOverride.threads`.

Keyboard: the row opens the thread; the options button opens a menu (arrows, Enter, Escape returns focus); rename commits on Enter (not while an IME composes) and Blur, cancels on Escape; delete asks first; Up and Down move between rows.

## Not included

Drag-to-reorder, searching message bodies, folders or projects, and a React Native version. Search matches titles (case, width and accents folded, every word must match); pass `match` to search something else.
