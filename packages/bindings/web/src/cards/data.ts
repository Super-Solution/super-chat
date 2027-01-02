// Cards that show data: table, stats, key-value, timeline, progress, comparison, checklist, callout, funnel, gauge, tree.

import type {
  CalloutCard, ChecklistCard, ComparisonCard, FunnelCard, GaugeCard, KeyValueCard, ProgressCard, StatsCard,
  TableCard, TimelineCard, TreeCard, TreeNode,
} from "@supersolutions/super-harness-core";
import { deltaTone, formatValue, sortRows, tableToTsv, toneClass } from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "../dom.js";
import { body, button, caption, delta, header, root, takeAway, value, type CardProps } from "../card.js";
import { chevron, statusMark, toneIcon, type StatusMarkKind } from "../icons.js";

const TRUNCATE_AT = 30;

type TableState = { sortBy?: string; sortDir: "asc" | "desc"; all: boolean; index?: Map<object, number>; rows?: unknown };

export const table = view<CardProps<TableCard>, TableState>({
  state: ({ spec }) => ({ sortBy: spec.sortBy, sortDir: spec.sortDir ?? "desc", all: false }),
  render: ({ env, spec, partial }, state, api) => {
    const rows = sortRows(spec.rows, state.sortBy, state.sortDir);
    if (state.rows !== spec.rows) {
      state.rows = spec.rows;
      state.index = new Map(spec.rows.map((row, i) => [row, i]));
    }
    const rowKey = (row: Record<string, unknown>) =>
      typeof row["id"] === "string" || typeof row["id"] === "number" ? (row["id"] as string | number) : (state.index!.get(row) ?? -1);
    const visible = state.all ? rows : rows.slice(0, TRUNCATE_AT);
    const toggle = (key: string) => {
      if (state.sortBy === key) state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
      else {
        state.sortBy = key;
        state.sortDir = "desc";
      }
      api.redraw();
    };
    return root(
      {},
      header(spec.title),
      body(
        "sc-table-wrap",
        { tabindex: 0 },
        h(
          "table",
          { class: "sc-table" },
          h(
            "thead",
            null,
            h(
              "tr",
              null,
              spec.columns.map((c) =>
                h(
                  "th",
                  {
                    key: c.key,
                    style: { textAlign: c.align ?? "left" },
                    "aria-sort": state.sortBy === c.key ? (state.sortDir === "asc" ? "ascending" : "descending") : undefined,
                  },
                  h("button", { type: "button", class: "sc-th-btn", onClick: () => toggle(c.key), disabled: Boolean(partial) }, c.label, state.sortBy === c.key ? chevron(state.sortDir === "asc") : null),
                ),
              ),
            ),
          ),
          h(
            "tbody",
            null,
            visible.length === 0 && !partial
              ? h("tr", null, h("td", { colspan: spec.columns.length, class: "sc-muted" }, "No rows."))
              : visible.map((row) =>
                  h(
                    "tr",
                    { key: rowKey(row) },
                    spec.columns.map((c) => {
                      const shown = value(env, row[c.key], c.format);
                      return h("td", { key: c.key, style: { textAlign: c.align ?? "left" } }, c.pill ? h("span", { class: "sc-pill" }, shown) : shown);
                    }),
                  ),
                ),
          ),
        ),
      ),
      rows.length > TRUNCATE_AT
        ? button(state.all ? env.labels.showLess : env.labels.showAll(rows.length), () => {
            state.all = !state.all;
            api.redraw();
          }, "sc-btn--ghost sc-btn--sm sc-table__more")
        : null,
      spec.caption ? caption(spec.caption) : null,
      partial
        ? null
        : takeAway({
            env,
            text: () => tableToTsv(spec.columns.map((c) => c.label), rows.map((row) => spec.columns.map((c) => formatValue(row[c.key], c.format)))),
            filename: "table.tsv",
            mimeType: "text/tab-separated-values",
          }),
    );
  },
});

export const stats = ({ env, spec }: CardProps<StatsCard>): VNode =>
  root(
    {},
    header(spec.title),
    body(
      "sc-stats",
      {},
      spec.items.map((item) =>
        h(
          "div",
          { class: "sc-stat" },
          h("div", { class: "sc-stat__label" }, item.label),
          h("div", { class: `sc-stat__value${toneClass(item.tone)}` }, value(env, item.value, item.format)),
          item.delta != null ? h("div", { class: `sc-stat__delta sc-tone--${deltaTone(item.delta)}` }, delta(env, item.delta, item.deltaFormat ?? "percent")) : null,
          item.hint ? h("div", { class: "sc-muted sc-stat__hint" }, item.hint) : null,
        ),
      ),
    ),
  );

export const keyValue = ({ env, spec }: CardProps<KeyValueCard>): VNode =>
  root(
    {},
    header(spec.title),
    body(
      "sc-kv",
      { tag: "dl" },
      spec.items.map((item) =>
        h("div", { class: "sc-kv__row" }, h("dt", null, item.label), h("dd", { class: `${item.mono ? "sc-mono" : ""}${toneClass(item.tone)}` }, value(env, item.value, item.format))),
      ),
    ),
  );

export const timeline = ({ env, spec }: CardProps<TimelineCard>): VNode =>
  root(
    {},
    header(spec.title),
    body(
      "sc-timeline",
      { tag: "ol" },
      spec.events.map((e) =>
        h(
          "li",
          { class: `sc-timeline__item${toneClass(e.tone)}` },
          h("span", { class: "sc-timeline__dot", "aria-hidden": true }),
          h(
            "div",
            null,
            h("div", { class: "sc-timeline__label" }, e.label),
            h("div", { class: "sc-muted sc-timeline__at" }, value(env, e.at, "datetime")),
            e.detail ? h("div", { class: "sc-timeline__detail" }, e.detail) : null,
          ),
        ),
      ),
    ),
  );

export const progress = ({ env, spec }: CardProps<ProgressCard>): VNode => {
  const done = spec.steps.filter((s) => s.status === "done").length;
  const fraction = spec.fraction ?? (spec.steps.length ? done / spec.steps.length : 0);
  return root(
    {},
    header(spec.title),
    h(
      "div",
      { class: "sc-progress", role: "progressbar", "aria-label": spec.title ?? env.labels.progress, "aria-valuenow": Math.round(fraction * 100), "aria-valuemin": 0, "aria-valuemax": 100 },
      h("div", { class: "sc-progress__bar", style: { width: `${Math.min(100, fraction * 100)}%` } }),
    ),
    body(
      "sc-steps",
      { tag: "ul" },
      spec.steps.map((s) =>
        h(
          "li",
          { class: `sc-step sc-step--${s.status}` },
          h("span", { class: "sc-step__icon" }, statusMark(s.status as StatusMarkKind)),
          h("span", { class: "sc-step__label" }, s.label),
          s.detail ? h("span", { class: "sc-muted sc-step__detail" }, s.detail) : null,
        ),
      ),
    ),
  );
};

export const comparison = ({ env, spec }: CardProps<ComparisonCard>): VNode => {
  const best = (on: boolean | undefined) => (on ? "sc-compare__best" : undefined);
  return root(
    {},
    header(spec.title),
    body(
      "sc-table-wrap",
      { tabindex: 0 },
      h(
        "table",
        { class: "sc-table sc-compare" },
        h(
          "thead",
          null,
          h(
            "tr",
            null,
            h("th", { scope: "col" }, h("span", { class: "sc-sr-only" }, env.labels.criterion)),
            spec.options.map((o) => h("th", { key: o.id, class: best(o.highlight) }, h("div", null, o.label), o.note ? h("div", { class: "sc-muted sc-compare__note" }, o.note) : null)),
          ),
        ),
        h(
          "tbody",
          null,
          spec.criteria.map((c) =>
            h(
              "tr",
              { class: c.weight === "high" ? "sc-compare__key" : undefined },
              h("th", { scope: "row" }, c.label, c.detail ? h("div", { class: "sc-muted sc-compare__note" }, c.detail) : null),
              spec.options.map((o) => {
                const v = c.values[o.id];
                return h(
                  "td",
                  { key: o.id, class: best(o.highlight) },
                  v === true ? h("span", { class: "sc-compare__yes" }, statusMark("done", "yes"))
                  : v === false ? h("span", { class: "sc-compare__no" }, statusMark("failed", "no"))
                  : v == null ? h("span", { class: "sc-muted" }, "—")
                  : formatValue(v),
                );
              }),
            ),
          ),
        ),
      ),
    ),
  );
};

const CHECK_MARK: Record<string, StatusMarkKind> = { done: "done", todo: "pending", blocked: "failed", na: "skipped" };

export const checklist = ({ spec, partial }: CardProps<ChecklistCard>): VNode => {
  const groups: { name?: string; items: ChecklistCard["items"] }[] = [];
  for (const item of spec.items) {
    const last = groups[groups.length - 1];
    if (last && last.name === item.group) last.items.push(item);
    else groups.push({ name: item.group, items: [item] });
  }
  const done = spec.items.filter((i) => i.status === "done").length;
  const relevant = spec.items.filter((i) => i.status !== "na").length;
  return root(
    {},
    header(spec.title, partial ? null : h("span", { class: "sc-pill" }, `${done}/${relevant} done`), "span"),
    groups.map((g) =>
      body(
        "sc-checkgroup",
        {},
        g.name ? h("div", { class: "sc-panel__label" }, g.name) : null,
        h(
          "ul",
          { class: "sc-checklist" },
          g.items.map((item) =>
            h(
              "li",
              { class: `sc-check sc-check--${item.status}` },
              h("span", { class: "sc-check__icon" }, statusMark((Object.hasOwn(CHECK_MARK, item.status) ? CHECK_MARK[item.status] : undefined) ?? "pending")),
              h(
                "span",
                { class: "sc-check__body" },
                h("span", { class: "sc-check__label" }, item.label),
                item.detail ? h("span", { class: "sc-muted sc-check__detail" }, item.detail) : null,
              ),
            ),
          ),
        ),
      ),
    ),
  );
};

export const callout = ({ spec }: CardProps<CalloutCard>): VNode =>
  root(
    { class: `sc-callout sc-callout--${spec.tone}`, role: spec.tone === "danger" ? "alert" : undefined },
    spec.tone === "note" ? null : h("span", { class: "sc-callout__icon" }, toneIcon(spec.tone)),
    body("", {}, spec.title ? h("div", { class: "sc-callout__title" }, spec.title) : null, h("div", { class: "sc-callout__body" }, spec.body)),
  );

export const funnel = ({ env, spec }: CardProps<FunnelCard>): VNode => {
  const top = Math.max(...spec.stages.map((s) => s.value), 1);
  const rate = (i: number) => {
    const prev = i > 0 ? spec.stages[i - 1]! : null;
    return prev && prev.value > 0 ? spec.stages[i]!.value / prev.value : null;
  };
  let dropAt = -1;
  let dropRate = Infinity;
  spec.stages.forEach((_, i) => {
    const r = rate(i);
    if (r !== null && r < dropRate) {
      dropRate = r;
      dropAt = i;
    }
  });
  return root(
    {},
    header(spec.title),
    body(
      "sc-funnel",
      {},
      spec.stages.map((stage, i) => {
        const r = rate(i);
        return h(
          "div",
          { class: "sc-funnel__row" },
          h("div", { class: "sc-funnel__label" }, stage.label, stage.note ? h("span", { class: "sc-muted sc-funnel__note" }, stage.note) : null),
          h("div", { class: "sc-funnel__track" }, h("div", { class: "sc-funnel__bar", style: { width: `${Math.max(2, (stage.value / top) * 100)}%` } })),
          h("span", { class: "sc-funnel__value" }, value(env, stage.value, spec.format ?? "number")),
          h(
            "div",
            { class: "sc-funnel__rate" },
            r === null ? h("span", { class: "sc-muted" }, "—") : h("span", { class: i === dropAt ? "sc-funnel__drop" : "sc-muted" }, value(env, r * 100, "percent")),
          ),
        );
      }),
    ),
  );
};

export const gauge = ({ env, spec }: CardProps<GaugeCard>): VNode => {
  const min = spec.min ?? 0;
  const max = spec.max ?? 100;
  const clamped = Math.min(max, Math.max(min, spec.value));
  const at = (v: number) => `${((v - min) / (max - min)) * 100}%`;
  const band = spec.bands?.find((b) => clamped >= b.from && clamped <= b.to);
  const format = spec.format ?? "number";
  return root(
    {},
    header(spec.title),
    body("sc-gauge", {}, h("div", { class: "sc-gauge__value" }, value(env, spec.value, format)), band || spec.label ? h("div", { class: "sc-gauge__label" }, spec.label ?? band?.label) : null),
    h(
      "div",
      { class: "sc-gauge__track", role: "meter", "aria-label": spec.title ?? spec.label ?? env.labels.gauge, "aria-valuenow": clamped, "aria-valuemin": min, "aria-valuemax": max },
      (spec.bands ?? []).map((b) =>
        h("div", {
          class: `sc-gauge__band sc-tone--${b.tone ?? "neutral"}${band === b ? " sc-gauge__band--on" : ""}`,
          style: { left: at(b.from), width: `${((b.to - b.from) / (max - min)) * 100}%` },
          title: b.label,
        }),
      ),
      h("div", { class: "sc-gauge__needle", style: { left: at(clamped) } }),
    ),
    h(
      "div",
      { class: "sc-gauge__scale" },
      h("span", { class: "sc-muted sc-mono" }, value(env, min, format)),
      spec.bands?.length
        ? h("span", { class: "sc-gauge__bandlabels" }, spec.bands.map((b) => h("span", { class: `sc-muted${band === b ? " sc-gauge__bandlabel--on" : ""}` }, b.label)))
        : null,
      h("span", { class: "sc-muted sc-mono" }, value(env, max, format)),
    ),
  );
};

const branch = (node: TreeNode): VNode =>
  h(
    "li",
    { class: "sc-treenode" },
    h(
      "div",
      { class: "sc-treenode__row" },
      node.tone && node.tone !== "neutral" ? h("span", { class: `sc-treenode__mark sc-tone--${node.tone}`, "aria-hidden": true }) : null,
      h("span", { class: "sc-treenode__label" }, node.label),
      node.detail ? h("span", { class: "sc-muted sc-treenode__detail" }, node.detail) : null,
    ),
    node.children?.length ? h("ul", { class: "sc-tree__children" }, node.children.map(branch)) : null,
  );

export const tree = ({ spec }: CardProps<TreeCard>): VNode => root({}, header(spec.title), body("sc-tree", { tag: "ul" }, spec.nodes.map(branch)));
