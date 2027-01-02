// Every card kind a registry knows, each drawn live from a sample beside the spec that made it, with a replay of the
// card arriving. For your own docs page or development tools.

import { BUILTIN_CARDS, CardRegistry, parsePartialJson, type CardAction, type CardKindDefinition, type CardSpec } from "@supersolutions/super-harness-core";
import { h, view, type Child, type VNode } from "./dom.js";
import { createEnvBase, makeEnv, mount, type CardOptions, type MountHandle } from "./host.js";
import { cardView, skeleton } from "./renderer.js";
import type { Env } from "./env.js";

export type CardCatalogLabels = {
  title: string;
  interactive: string;
  refreshable: string;
  custom: string;
  spec: string;
  replay: string;
  noSample: string;
  /** The heading over the kinds that only show something. */
  readOnly: string;
  /** The heading over the kinds that ask the person something. */
  asks: string;
};

const EN: CardCatalogLabels = {
  title: "Card kinds",
  interactive: "Interactive",
  refreshable: "Refreshable",
  custom: "Custom",
  spec: "Spec",
  replay: "Replay streaming",
  noSample: "No sample for this kind yet.",
  readOnly: "Show information",
  asks: "Ask the person",
};

export const catalogLabelsZhTW: CardCatalogLabels = {
  title: "卡片種類",
  interactive: "互動",
  refreshable: "可更新",
  custom: "自定義",
  spec: "Spec",
  replay: "重播串流",
  noSample: "這個種類還沒有範例。",
  readOnly: "呈現資訊",
  asks: "詢問使用者",
};

export type MountCardCatalogOptions = CardOptions & {
  catalogLabels?: Partial<CardCatalogLabels>;
  /** A sample spec (or several) per kind. A kind without one is listed with its summary and no preview. */
  samples?: Readonly<Record<string, CardSpec | readonly CardSpec[]>>;
  /** Which kinds to show, in this order. Default: every kind in the registry, read-only ones first. */
  kinds?: readonly string[];
  /** Receives what the person does with an interactive sample. Without it, those samples are read-only. */
  respond?: (action: Omit<CardAction, "at">) => void;
  showSpec?: boolean;
  replay?: boolean;
  /** The heading. `null` for none. */
  title?: string | null;
  idPrefix?: string;
};

/** How many frames a replay takes, whatever the spec's length. */
const REPLAY_FRAMES = 36;
const REPLAY_TICK_MS = 45;

type SampleProps = { env: Env; labels: CardCatalogLabels; id: string; spec: CardSpec; interactive: boolean; options: MountCardCatalogOptions; key?: string | number };
/** `frame` undefined: not replaying. `null`: replaying with nothing to draw yet. */
type SampleState = { frame?: CardSpec | null; timer?: ReturnType<typeof setInterval> };

const sample = view<SampleProps, SampleState>({
  state: () => ({}),
  render: ({ env, labels, id, spec, interactive, options }, state, api): VNode => {
    const replaying = state.frame !== undefined;
    const showSpec = options.showSpec !== false;
    const start = () => {
      clearInterval(state.timer);
      const text = JSON.stringify(spec);
      const step = Math.max(1, Math.ceil(text.length / REPLAY_FRAMES));
      let at = 0;
      state.frame = null;
      state.timer = setInterval(() => {
        at += step;
        if (at >= text.length) {
          clearInterval(state.timer);
          state.frame = undefined;
        } else state.frame = env.registry.partial(parsePartialJson(text.slice(0, at)).value) ?? null;
        api.redraw();
      }, REPLAY_TICK_MS);
      api.redraw();
    };
    const preview: Child = replaying
      ? state.frame
        ? cardView({ env, card: { id, spec: state.frame }, partial: true })
        : skeleton({ env })
      : cardView({ env, card: { id, spec, ...(interactive ? { callId: id } : {}) }, respond: interactive ? options.respond : undefined });
    return h(
      "div",
      { class: showSpec ? "sc-catalog__sample sc-catalog__sample--split" : "sc-catalog__sample" },
      showSpec
        ? h("div", { class: "sc-catalog__spec" }, h("div", { class: "sc-catalog__spec-label" }, labels.spec), h("pre", { class: "sc-pre sc-catalog__code", tabindex: 0 }, JSON.stringify(spec, null, 2)))
        : null,
      h(
        "div",
        { class: "sc-catalog__preview", "aria-busy": replaying || undefined },
        preview,
        options.replay !== false ? h("button", { key: "replay", type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm sc-catalog__replay", onClick: start, disabled: replaying }, labels.replay) : null,
      ),
    );
  },
  destroy: (state) => clearInterval(state.timer),
});

const builtinKinds = /* @__PURE__ */ (() => new Set(BUILTIN_CARDS.map((c) => c.kind as string)))();

const asList = (given: CardSpec | readonly CardSpec[] | undefined): readonly CardSpec[] => (given === undefined ? [] : Array.isArray(given) ? given : [given as CardSpec]);

export function mountCardCatalog(container: HTMLElement, options: MountCardCatalogOptions = {}): MountHandle<MountCardCatalogOptions> {
  return mount(container, options, (redraw) => {
    const base = createEnvBase(redraw);
    let env: Env;
    return {
      class: "sc-cataloghost",
      options: (current) => {
        env = makeEnv(undefined as never, { ...current, registry: current.registry ?? new CardRegistry(BUILTIN_CARDS) }, base);
      },
      draw: (current) => {
        const labels = { ...EN, ...current.catalogLabels };
        const prefix = current.idPrefix ?? "card-";
        const all = current.kinds ? current.kinds.map((k) => env.registry.get(k)).filter((d): d is CardKindDefinition => Boolean(d)) : env.registry.list();
        const groups: [string, CardKindDefinition[]][] = current.kinds
          ? [["", all]]
          : [
              [labels.readOnly, all.filter((d) => !d.interactive)],
              [labels.asks, all.filter((d) => d.interactive)],
            ];
        const entry = (def: CardKindDefinition) => {
          const samples = asList(current.samples?.[def.kind]);
          const id = `${prefix}${def.kind}`;
          return h(
            "article",
            { key: def.kind, id, class: "sc-catalog__kind" },
            h(
              "div",
              { class: "sc-catalog__head" },
              h("span", { class: "sc-catalog__name" }, def.kind),
              def.interactive ? h("span", { class: "sc-pill sc-pill--info" }, labels.interactive) : null,
              def.bindable ? h("span", { class: "sc-pill" }, labels.refreshable) : null,
              builtinKinds.has(def.kind) ? null : h("span", { class: "sc-pill" }, labels.custom),
            ),
            h("p", { class: "sc-catalog__summary" }, def.summary),
            samples.length
              ? samples.map((spec, i) => sample({ key: i, env, labels, id: `${id}-${i}`, spec, interactive: Boolean(def.interactive), options: current }))
              : h("p", { class: "sc-muted sc-catalog__empty" }, labels.noSample),
          );
        };
        return h(
          "div",
          { class: "sc-catalog" },
          current.title === null ? null : h("h2", { class: "sc-catalog__title" }, current.title ?? labels.title),
          h(
            "nav",
            { class: "sc-catalog__nav", "aria-label": labels.title },
            all.map((d) => h("a", { key: d.kind, href: `#${prefix}${d.kind}` }, d.kind)),
          ),
          groups.map(([heading, defs]) =>
            defs.length
              ? h("section", { key: heading || "all", class: "sc-catalog__group" }, heading ? h("h3", { class: "sc-catalog__group-title" }, heading) : null, defs.map(entry))
              : null,
          ),
        );
      },
    };
  });
}
