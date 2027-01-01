// The saved conversations: search, pin, rename, delete and start a new one. Needs a `threadStore` on the client.

import { useMemo, useState } from "react";
import { FlatList, Pressable, Text, TextInput, View } from "react-native";
import { useThreadList } from "@supersolutions/super-chat-react";
import {
  createThreadStatuses, filterThreads, groupThreads, sortThreads,
  type ThreadMeta, type ThreadSort, type ThreadStatus,
} from "@supersolutions/super-harness-core";
import type { LabelsOverride } from "@supersolutions/super-chat-ui-core";
import { nativeLabels } from "./labels.js";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";

export type ThreadListProps = {
  theme?: ChatTheme;
  locale?: string;
  strings?: LabelsOverride;
  /** Show the search box. Default true. */
  search?: boolean;
  /** Statuses to add to the kit's (running, unread, archived). */
  statuses?: readonly ThreadStatus[];
  /** Built-in status ids to leave out. */
  omitStatuses?: readonly string[];
  /** `date` (default), `status`, or `none`. */
  groupBy?: "none" | "date" | "status";
  sort?: ThreadSort;
  /** Replaces the title match. */
  match?: (thread: ThreadMeta, query: string) => boolean;
  /** The strip that narrows the list by status. Default true. */
  statusFilter?: boolean;
  /** Called when a row was opened, or a new conversation started (`undefined`): close a drawer here. */
  onOpen?: (id: string | undefined) => void;
};

type Row = { group: string } | { thread: ThreadMeta };

export function ThreadList({ theme, locale, strings, search = true, statuses: extra, omitStatuses, groupBy = "date", sort, match, statusFilter = true, onOpen }: ThreadListProps) {
  const list = useThreadList();
  const colors = useChatTheme(theme);
  const layout = useChatLayout();
  const words = useMemo(() => nativeLabels(locale, strings), [locale, strings]);
  const L = words.threads;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<string>();
  const [menu, setMenu] = useState<{ id: string; mode: "menu" | "rename" | "remove"; title: string }>();
  const [failed, setFailed] = useState(false);
  const statuses = useMemo(() => createThreadStatuses(extra ?? [], { omit: omitStatuses }), [extra, omitStatuses]);
  const statusName = (status: ThreadStatus) => (status.builtin ? (L.status[status.id] ?? status.label) : status.label);
  const groupName = (id: string) => L.group[id] ?? (statuses.get(id) ? statusName(statuses.get(id)!) : id);
  const context = { running: list.running, now: Date.now() };
  const rows: Row[] = groupThreads(sortThreads(filterThreads(list.threads, statuses, { query, status: filter, match }, context), { pinnedFirst: true, ...sort }), groupBy, statuses, context.now)
    .flatMap((group): Row[] => [...(group.id === "all" ? [] : [{ group: group.id }]), ...group.items.map((thread) => ({ thread }))]);
  // A filter is offered for each status some conversation is in.
  const chips = statuses.all.filter((status) => filter === status.id || filterThreads(list.threads, statuses, { status: status.id }, context).length > 0);
  const run = (work: Promise<unknown>) => {
    setFailed(false);
    setMenu(undefined);
    void work.catch(() => setFailed(true));
  };
  const button = (label: string, onPress: () => void, danger = false) => <Pressable accessibilityRole="button" onPress={onPress}
    style={{ minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: colors.border }}>
    <Text style={{ color: danger ? colors.danger : colors.text }}>{label}</Text>
  </Pressable>;

  return <View style={{ flex: 1, gap: 8, padding: layout.gutter, backgroundColor: colors.surface }}>
    {button(L.newThread, () => {
      list.create();
      onOpen?.(undefined);
    })}
    {search ? <TextInput value={query} onChangeText={setQuery} accessibilityLabel={L.search} placeholder={L.search} placeholderTextColor={colors.muted}
      style={{ color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, minHeight: layout.touchTarget }} /> : null}
    {failed ? <Text accessibilityRole="alert" style={{ color: colors.danger }}>{L.failed}</Text> : null}
    {statusFilter && chips.length ? <View accessibilityLabel={L.filter} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {[undefined, ...chips].map((status) => {
        const on = filter === status?.id;
        return <Pressable key={status?.id ?? "all"} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => setFilter(status?.id)} hitSlop={6}
          style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, borderWidth: 1, borderColor: on ? colors.accent : colors.border }}>
          <Text style={{ color: on ? colors.accent : colors.muted, fontSize: 13 }}>{status ? statusName(status) : L.filterAll}</Text>
        </Pressable>;
      })}
    </View> : null}
    <FlatList
      data={rows}
      keyExtractor={(row) => ("group" in row ? `group:${row.group}` : row.thread.id)}
      keyboardShouldPersistTaps="handled"
      ListEmptyComponent={<Text style={{ color: colors.muted, paddingVertical: 12 }}>{list.threads.length ? L.noMatch : L.empty}</Text>}
      renderItem={({ item: row }) => {
        if ("group" in row) return <Text accessibilityRole="header" style={{ color: colors.muted, fontSize: 12, paddingTop: 10, paddingBottom: 4, paddingHorizontal: 8 }}>{groupName(row.group)}</Text>;
        const item = row.thread;
        const title = item.title?.trim() || L.untitled;
        const open = menu?.id === item.id ? menu : undefined;
        const marks = [...statuses.derivedFor(item, context), statuses.assignedOf(item)].filter((status): status is ThreadStatus => Boolean(status));
        return <View style={{ borderRadius: 8, backgroundColor: item.id === list.activeId ? colors.userMessage : colors.surface }}>
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Pressable accessibilityRole="button" accessibilityState={{ selected: item.id === list.activeId }} style={{ flex: 1, minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 8 }}
              onPress={() => {
                setMenu(undefined);
                void list.open(item.id).then((ok) => ok && onOpen?.(item.id)).catch(() => setFailed(true));
              }}>
              <Text numberOfLines={1} style={{ color: colors.text }}>{item.pinnedAt ? "📌 " : ""}{title}</Text>
              {marks.length ? <Text style={{ color: colors.accent, fontSize: 12 }}>{marks.map(statusName).join(" · ")}</Text> : null}
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={L.options(title)} accessibilityState={{ expanded: Boolean(open) }} hitSlop={8}
              style={{ minWidth: layout.touchTarget, minHeight: layout.touchTarget, alignItems: "center", justifyContent: "center" }}
              onPress={() => setMenu(open ? undefined : { id: item.id, mode: "menu", title })}>
              <Text style={{ color: colors.muted, fontSize: 18 }}>⋯</Text>
            </Pressable>
          </View>
          {open?.mode === "menu" ? <View style={{ gap: 6, padding: 8 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {button(L.rename, () => setMenu({ ...open, mode: "rename", title: item.title ?? "" }))}
              {button(item.pinnedAt ? L.unpin : L.pin, () => run(list.pin(item.id, !item.pinnedAt)))}
              {button(L.remove, () => setMenu({ ...open, mode: "remove" }), true)}
            </View>
            {statuses.assignable.length ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <Text style={{ color: colors.muted, fontSize: 13 }}>{L.setStatus}</Text>
              {statuses.assignable.map((status) => <View key={status.id}>
                {button(`${item.status === status.id ? "✓ " : ""}${statusName(status)}`, () => run(list.setStatus(item.id, item.status === status.id ? null : status.id)))}
              </View>)}
              {item.status ? button(L.noStatus, () => run(list.setStatus(item.id, null))) : null}
            </View> : null}
          </View> : null}
          {open?.mode === "rename" ? <View style={{ flexDirection: "row", gap: 6, padding: 8 }}>
            <TextInput autoFocus value={open.title} onChangeText={(next) => setMenu({ ...open, title: next })} accessibilityLabel={L.renameField}
              style={{ flex: 1, color: colors.text, borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 8 }} />
            {button(words.memorySave, () => (open.title.trim() ? run(list.rename(item.id, open.title.trim())) : setMenu(undefined)))}
            {button(words.cancel, () => setMenu(undefined))}
          </View> : null}
          {open?.mode === "remove" ? <View style={{ gap: 6, padding: 8 }}>
            <Text style={{ color: colors.text }}>{L.confirmRemove(title)}</Text>
            <View style={{ flexDirection: "row", gap: 6 }}>
              {button(L.confirmYes, () => run(list.remove(item.id)), true)}
              {button(L.confirmNo, () => setMenu(undefined))}
            </View>
          </View> : null}
        </View>;
      }}
    />
  </View>;
}
