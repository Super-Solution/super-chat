// An interface the agent composed itself: the same sanitised component tree the React binding draws, with its data and
// its actions going through the client.

import {
  SURFACE_LIMITS,
  SurfaceCatalogue,
  evaluateSurfaceCondition,
  findUnsafe,
  getAt,
  resolveSurfaceAction,
  resolveSurfaceValue,
  safeSurfaceUrl,
  sanitizeSurfaceSpec,
  setAt,
  type BindingScope,
  type Card,
  type CardAction,
  type CardValueFormat,
  type SurfaceAction,
  type SurfaceActivity,
  type SurfaceCardAnswer,
  type SurfaceComponent,
  type SurfaceCondition,
  type SurfaceSpec,
} from "@supersolutions/super-harness-core";
import { deltaTone, toneClass } from "@supersolutions/super-chat-ui-core";
import { h, view, type Child, type VNode, type ViewApi } from "./dom.js";
import { delta, value, type CardProps } from "./card.js";
import { cardView, isInteractive } from "./renderer.js";
import type { Env } from "./env.js";
import { surfacePart } from "./surface-part.js";

type Press = (componentId: string, scope: { item?: unknown; index?: number }) => void;

type Ctx = {
  env: Env;
  api: ViewApi;
  local: { tabs: Map<string, string>; drafts: Map<string, string> };
  surfaceId: string;
  byId: ReadonlyMap<string, SurfaceComponent>;
  issues: ReadonlyMap<string, { message?: string }>;
  data: Record<string, unknown>;
  partial: boolean;
  pending?: { id?: string; component?: unknown; kind?: unknown };
  activity?: SurfaceActivity;
  write: (path: string, value: unknown) => void;
  press: Press;
  answer: (componentId: string, answer: Omit<SurfaceCardAnswer, "at">) => void;
};

type Node = { ctx: Ctx; component: SurfaceComponent; props: Record<string, unknown>; scope: BindingScope; trail: readonly string[] };

const CONTAINERS = new Set(["Stack", "Grid", "Section", "Tabs", "List"]);
const STRUCTURAL = new Set(["id", "component", "children", "child", "tabs", "action", "disabledWhen", "visibleWhen", "value", "spec"]);
const INPUTS = new Set(["Field", "Select", "Toggle", "Slider", "Tabs"]);
const BUTTON_VARIANTS: Record<string, string> = { primary: " sc-btn--primary", ghost: " sc-btn--ghost", danger: " sc-btn--danger" };

const gap = (g: unknown) => ` sc-surface-gap--${typeof g === "string" ? g : "md"}`;
const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
const boundPath = (component: SurfaceComponent) => (component["value"] as { $path?: string } | undefined)?.$path;
const targetValue = (e: Event) => (e.target as HTMLInputElement).value;

const unshown = (message?: string): VNode =>
  h("div", { class: "sc-surface-fallback", role: "note" }, h("span", { class: "sc-surface-fallback__title" }, "This part couldn’t be shown."), message ? h("span", { class: "sc-muted" }, message) : null);

function pendingPart(part?: { component?: unknown; kind?: unknown }): VNode {
  const type = typeof part?.component === "string" ? part.component : undefined;
  const kind = !type ? "unknown" : type === "Card" ? `card-${typeof part?.kind === "string" ? part.kind : "other"}` : type.toLowerCase();
  return h("div", { class: `sc-surface-pending sc-surface-pending--${kind}`, "aria-hidden": true }, h("span"), h("span"));
}

const children = (ctx: Ctx, ids: unknown, scope: BindingScope, trail: readonly string[]): Child =>
  Array.isArray(ids) ? ids.map((id: string) => node(ctx, id, scope, trail)) : null;

const field = (id: string, label: string, helper: string, control: VNode): VNode =>
  h(
    "div",
    { class: "sc-field sc-surface-field" },
    h("label", { class: "sc-field__label", for: id }, label),
    control,
    helper ? h("span", { id: `${id}-help`, class: "sc-surface-text sc-surface-text--caption" }, helper) : null,
  );

const PARTS: Record<string, (n: Node) => VNode> = {
  Stack: ({ ctx, component, props, scope, trail }) => {
    const name = [
      "sc-surface-stack",
      props["direction"] === "horizontal" ? "sc-surface-stack--row" : "",
      props["wrap"] === true ? "sc-surface-stack--wrap" : "",
      typeof props["align"] === "string" ? `sc-surface-align--${props["align"]}` : "",
      typeof props["justify"] === "string" ? `sc-surface-justify--${props["justify"]}` : "",
    ].filter(Boolean).join(" ");
    return h("div", { class: `${name}${gap(props["gap"])}` }, children(ctx, component["children"], scope, trail));
  },
  Grid: ({ ctx, component, props, scope, trail }) => {
    const columns = typeof props["columns"] === "number" ? Math.min(4, Math.max(1, props["columns"])) : 2;
    return h("div", { class: `sc-surface-grid sc-surface-grid--${columns}${gap(props["gap"])}` }, children(ctx, component["children"], scope, trail));
  },
  Section: ({ ctx, component, props, scope, trail }) => {
    const title = text(props["title"]);
    const description = text(props["description"]);
    const id = `${ctx.api.id}-${component.id}-h`;
    return h(
      "section",
      { class: `sc-surface-section${toneClass(props["tone"] as string)}`, "aria-labelledby": title ? id : undefined },
      title ? h("h3", { id, class: "sc-surface-section__title" }, title) : null,
      description ? h("p", { class: "sc-surface-section__description" }, description) : null,
      h("div", { class: "sc-surface-stack sc-surface-gap--md" }, children(ctx, component["children"], scope, trail)),
    );
  },
  Tabs: ({ ctx, component, props, scope, trail }) => {
    const base = `${ctx.api.id}-${component.id}`;
    const tabs = (component["tabs"] as { id: string; label: string; child: string }[]).slice(0, SURFACE_LIMITS.tabs);
    const path = boundPath(component);
    const requested = path ? text(getAt(ctx.data, path)) : ctx.local.tabs.get(component.id);
    const active = tabs.some((t) => t.id === requested) ? requested : tabs[0]?.id;
    const select = (id: string) => {
      if (path) return ctx.write(path, id);
      ctx.local.tabs.set(component.id, id);
      ctx.api.redraw();
    };
    const onKeyDown = (event: KeyboardEvent, index: number) => {
      const last = tabs.length - 1;
      const next =
        event.key === "ArrowRight" ? (index === last ? 0 : index + 1)
        : event.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
        : event.key === "Home" ? 0
        : event.key === "End" ? last
        : -1;
      if (next < 0) return;
      event.preventDefault();
      select(tabs[next]!.id);
      document.getElementById(`${base}-tab-${next}`)?.focus();
    };
    const current = tabs.find((t) => t.id === active);
    return h(
      "div",
      { class: "sc-surface-tabs" },
      h(
        "div",
        { class: "sc-surface-tabs__list", role: "tablist", "aria-label": text(props["label"]) || undefined },
        tabs.map((tab, index) =>
          h(
            "button",
            {
              key: tab.id,
              type: "button",
              role: "tab",
              id: `${base}-tab-${index}`,
              "aria-selected": tab.id === active,
              "aria-controls": `${base}-panel`,
              tabindex: tab.id === active ? 0 : -1,
              class: `sc-surface-tabs__tab${tab.id === active ? " sc-surface-tabs__tab--on" : ""}`,
              onClick: () => select(tab.id),
              onKeyDown: (event: KeyboardEvent) => onKeyDown(event, index),
            },
            tab.label,
          ),
        ),
      ),
      h(
        "div",
        { role: "tabpanel", id: `${base}-panel`, "aria-labelledby": `${base}-tab-${Math.max(0, tabs.findIndex((t) => t.id === active))}`, tabindex: 0, class: "sc-surface-tabs__panel" },
        current ? node(ctx, current.child, scope, trail) : null,
      ),
    );
  },
  List: ({ ctx, component, props, scope, trail }) => {
    const rows = Array.isArray(props["items"]) ? props["items"].slice(0, SURFACE_LIMITS.listItems) : [];
    if (!rows.length) {
      const empty = text(props["emptyText"]);
      return empty ? h("p", { class: "sc-surface-text sc-surface-text--caption" }, empty) : h("span", { hidden: true });
    }
    return h(
      "ul",
      { class: `sc-surface-list${gap(props["gap"])}` },
      rows.map((item, index) => h("li", null, node(ctx, component["child"] as string, { data: scope.data, item, index }, trail))),
    );
  },
  Divider: () => h("hr", { class: "sc-surface-divider" }),
  Text: ({ props }) => {
    const variant = typeof props["variant"] === "string" ? props["variant"] : "body";
    const tag = variant === "title" ? "h2" : variant === "heading" ? "h3" : variant === "code" ? "code" : "p";
    return h(tag, { class: `sc-surface-text sc-surface-text--${variant}${toneClass(props["tone"] as string)}` }, text(props["text"]));
  },
  Metric: ({ ctx, props }) => {
    const change = typeof props["delta"] === "number" ? props["delta"] : undefined;
    return h(
      "div",
      { class: "sc-surface-metric" },
      h("span", { class: "sc-surface-metric__label" }, text(props["label"])),
      h("span", { class: `sc-surface-metric__value${toneClass(props["tone"] as string)}` }, value(ctx.env, props["value"], props["format"] as CardValueFormat | undefined)),
      change !== undefined ? h("span", { class: `sc-surface-metric__delta${toneClass(deltaTone(change))}` }, delta(ctx.env, change, props["deltaFormat"] as CardValueFormat | undefined)) : null,
      text(props["hint"]) ? h("span", { class: "sc-surface-metric__hint" }, text(props["hint"])) : null,
    );
  },
  Badge: ({ props }) => h("span", { class: `sc-pill${typeof props["tone"] === "string" && props["tone"] !== "neutral" ? ` sc-pill--${props["tone"]}` : ""}` }, text(props["text"])),
  Image: ({ ctx, props }) => {
    const src = safeSurfaceUrl(props["src"], "image");
    if (!src) return unshown(ctx.env.labels.surfaceImageBlocked);
    const note = text(props["caption"]);
    return h(
      "figure",
      { class: "sc-surface-figure" },
      h("img", { src, alt: text(props["alt"]), loading: "lazy", referrerpolicy: "no-referrer" }),
      note ? h("figcaption", { class: "sc-surface-text sc-surface-text--caption" }, note) : null,
    );
  },
  Link: ({ props }) => {
    const href = safeSurfaceUrl(props["href"], "link");
    const label = text(props["text"]);
    return href ? h("a", { class: "sc-surface-link", href, target: "_blank", rel: "noopener noreferrer nofollow" }, label) : h("span", { class: "sc-surface-text" }, label);
  },
  Field: ({ ctx, component, props }) => {
    const id = `${ctx.api.id}-${component.id}`;
    const path = boundPath(component)!;
    const type = typeof props["type"] === "string" ? props["type"] : "text";
    const stored = getAt(ctx.data, path);
    const helper = text(props["helper"]);
    const shared = { id, class: "sc-input", disabled: ctx.partial, placeholder: text(props["placeholder"]) || undefined, "aria-describedby": helper ? `${id}-help` : undefined };
    const control =
      type === "textarea"
        ? h("textarea", { ...shared, rows: 3, value: text(stored), onInput: (e: Event) => ctx.write(path, targetValue(e)) })
        : type === "number"
          ? h("input", {
              ...shared,
              type: "number",
              inputmode: "decimal",
              min: props["min"],
              max: props["max"],
              step: props["step"],
              value: ctx.local.drafts.get(component.id) ?? text(stored),
              onInput: (e: Event) => {
                const raw = targetValue(e);
                ctx.local.drafts.set(component.id, raw);
                if (raw === "") ctx.write(path, null);
                else if (Number.isFinite(Number(raw))) ctx.write(path, Number(raw));
              },
              onBlur: () => {
                ctx.local.drafts.delete(component.id);
                ctx.api.redraw();
              },
            })
          : h("input", { ...shared, type: type === "date" ? "date" : "text", value: text(stored), onInput: (e: Event) => ctx.write(path, targetValue(e)) });
    return field(id, text(props["label"]), helper, control);
  },
  Select: ({ ctx, component, props }) => {
    const id = `${ctx.api.id}-${component.id}`;
    const path = boundPath(component)!;
    const options = (Array.isArray(props["options"]) ? props["options"] : []) as { value: string | number | boolean; label: string }[];
    const stored = getAt(ctx.data, path);
    const index = options.findIndex((o) => String(o.value) === String(stored));
    const helper = text(props["helper"]);
    return field(
      id,
      text(props["label"]),
      helper,
      h(
        "select",
        {
          id,
          class: "sc-input",
          disabled: ctx.partial,
          value: index < 0 ? "" : String(index),
          "aria-describedby": helper ? `${id}-help` : undefined,
          onChange: (e: Event) => {
            const option = options[Number(targetValue(e))];
            if (option) ctx.write(path, option.value);
          },
        },
        index < 0 ? h("option", { value: "", disabled: true }, "Choose…") : null,
        options.map((option, i) => h("option", { value: String(i) }, text(option.label))),
      ),
    );
  },
  Toggle: ({ ctx, component, props }) => {
    const id = `${ctx.api.id}-${component.id}`;
    const path = boundPath(component)!;
    const helper = text(props["helper"]);
    return h(
      "div",
      { class: "sc-surface-toggle" },
      h("input", {
        id,
        type: "checkbox",
        role: "switch",
        class: "sc-surface-toggle__input",
        checked: getAt(ctx.data, path) === true,
        disabled: ctx.partial,
        "aria-describedby": helper ? `${id}-help` : undefined,
        onChange: (e: Event) => ctx.write(path, (e.target as HTMLInputElement).checked),
      }),
      h("label", { for: id, class: "sc-surface-toggle__label" }, text(props["label"])),
      helper ? h("span", { id: `${id}-help`, class: "sc-surface-text sc-surface-text--caption sc-surface-toggle__help" }, helper) : null,
    );
  },
  Slider: ({ ctx, component, props }) => {
    const id = `${ctx.api.id}-${component.id}`;
    const path = boundPath(component)!;
    const min = Number(props["min"]);
    const stored = Number(getAt(ctx.data, path));
    const current = Number.isFinite(stored) ? stored : min;
    const shown = value(ctx.env, current, (props["format"] as CardValueFormat | undefined) ?? "number");
    return h(
      "div",
      { class: "sc-field sc-surface-field" },
      h("div", { class: "sc-surface-slider__head" }, h("label", { class: "sc-field__label", for: id }, text(props["label"])), h("output", { for: id, class: "sc-surface-slider__value" }, shown)),
      h("input", {
        id,
        type: "range",
        class: "sc-surface-slider",
        min,
        max: Number(props["max"]),
        step: props["step"],
        value: current,
        disabled: ctx.partial,
        "aria-valuetext": shown,
        onInput: (e: Event) => ctx.write(path, Number(targetValue(e))),
      }),
    );
  },
  Button: ({ ctx, component, props, scope }) => {
    const mine = ctx.activity?.componentId === component.id ? ctx.activity.state : undefined;
    const busy = mine === "running" || mine === "queued";
    const blocked = component["disabledWhen"] ? evaluateSurfaceCondition(component["disabledWhen"] as SurfaceCondition, scope) : false;
    const variant = text(props["variant"]);
    return h(
      "button",
      {
        type: "button",
        class: `sc-btn sc-surface-button${Object.hasOwn(BUTTON_VARIANTS, variant) ? BUTTON_VARIANTS[variant] : ""}`,
        disabled: ctx.partial || busy || blocked,
        "aria-busy": busy || undefined,
        onClick: () => ctx.press(component.id, { item: scope.item, index: scope.index }),
      },
      busy ? h("span", { class: "sc-spinner", "aria-hidden": true }) : null,
      text(props["label"]),
    );
  },
  Card: ({ ctx, component, scope }) => {
    const kind = component["kind"] as string;
    const spec = { ...(resolveSurfaceValue(component["spec"], scope) as Record<string, unknown>), kind };
    const verdict = ctx.env.registry.validate(spec);
    if (!verdict.ok) return ctx.partial ? pendingPart() : unshown(verdict.error);
    const bind = component["bind"] as string | undefined;
    const stored = bind ? (getAt(ctx.data, bind) as SurfaceCardAnswer | undefined) : undefined;
    const cardId = `${ctx.surfaceId}:${component.id}:${scope.index ?? 0}`;
    const card: Card = { id: cardId, spec: spec as Card["spec"], ...(stored ? { action: { cardId, kind, type: stored.type, value: stored.value, at: stored.at } as CardAction } : {}) };
    const interactive = isInteractive(ctx.env, kind) && !ctx.partial;
    const drawn = cardView({
      env: ctx.env,
      card,
      ...(interactive
        ? { answered: Boolean(stored), respond: (action) => ctx.answer(component.id, { type: action.type, value: action.value }) }
        : { partial: ctx.partial }),
    });
    return h("div", { class: "sc-surface-card", style: { display: "contents" } }, drawn);
  },
};

function node(ctx: Ctx, id: string, scope: BindingScope, trail: readonly string[]): Child {
  const component = ctx.byId.get(id);
  if (!component) return ctx.partial ? pendingPart(ctx.pending?.id === id ? ctx.pending : undefined) : unshown(ctx.issues.get(id)?.message);
  if (trail.includes(id) || trail.length >= SURFACE_LIMITS.depth) return unshown();
  if (component.visibleWhen && !evaluateSurfaceCondition(component.visibleWhen, scope)) return null;
  if (ctx.partial && id === ctx.pending?.id && !CONTAINERS.has(component.component)) return pendingPart(component);
  const props: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(component)) {
    if (STRUCTURAL.has(key) && !(key === "value" && !INPUTS.has(component.component))) continue;
    props[key] = resolveSurfaceValue(v, scope);
  }
  const draw = Object.hasOwn(PARTS, component.component) ? PARTS[component.component] : undefined;
  if (!draw) {
    const own = ctx.env.surfaces?.components;
    const part = own && Object.hasOwn(own, component.component) ? own[component.component] : undefined;
    const none = () => unshown(ctx.env.labels.surfaceNoRenderer(String(component.component)));
    if (!part) return none();
    return surfacePart({ key: `own:${id}`, part, component, props, partial: ctx.partial, children: children(ctx, component["children"], scope, [...trail, id]), failed: none });
  }
  try {
    return draw({ ctx, component, props, scope, trail: [...trail, id] });
  } catch (error) {
    console.error("[super-chat] Part of an interface failed to render.", error);
    return unshown(ctx.env.labels.surfacePartFailed);
  }
}

type Props = { env: Env; spec: SurfaceSpec; partial?: boolean; activity?: SurfaceActivity; surfaceId?: string; key?: string | number };

type State = Ctx["local"] & { data?: Record<string, unknown>; source?: unknown };

/**
 * One surface. With `surfaceId`, data writes, button presses and card answers go to the client; without it (a preview,
 * or a half-written surface) its data stays here.
 */
export const surface = view<Props, State>({
  state: () => ({ tabs: new Map(), drafts: new Map() }),
  render: ({ env, spec, partial = false, activity, surfaceId }, state, api) => {
    if (spec.deleted) return h("div", { class: "sc-card sc-card--muted" }, h("div", { class: "sc-muted" }, spec.title ? `“${spec.title}” was removed.` : "This interface was removed."));
    if (spec.expired) return h("div", { class: "sc-card sc-card--muted" }, h("div", { class: "sc-muted" }, "This interface expired from saved history. Ask the agent to rebuild it."));
    const catalogue = env.surfaces?.catalogue ?? env.client.getConfig().surfaceCatalogue ?? new SurfaceCatalogue({ cards: env.registry });
    const clean = sanitizeSurfaceSpec(spec, catalogue);
    if (state.source !== spec.data) {
      state.source = spec.data;
      state.data = findUnsafe(spec.data) ? {} : spec.data;
    }
    const live = surfaceId !== undefined && !partial;
    const data = live ? spec.data : (state.data ?? {});
    const byId = new Map(clean.components.map((c) => [c.id, c]));
    const write = (path: string, next: unknown) => {
      if (live) env.client.setSurfaceData(surfaceId, path, next);
      else {
        state.data = setAt(state.data ?? {}, path, next) ?? state.data;
        api.redraw();
      }
    };
    const ctx: Ctx = {
      env,
      api,
      local: state,
      surfaceId: clean.surfaceId,
      byId,
      issues: new Map((clean.issues ?? []).flatMap((i) => (i.componentId ? [[i.componentId, i] as const] : []))),
      data,
      partial,
      pending: partial ? spec.pending : undefined,
      activity: partial ? undefined : activity,
      write,
      press: (componentId, scope) => {
        if (live) return void env.client.dispatchSurfaceAction(surfaceId, componentId, scope);
        const action = byId.get(componentId)?.["action"] as SurfaceAction | undefined;
        if (!action) return;
        const resolved = resolveSurfaceAction(action, { data, ...scope });
        if (resolved.type === "set") for (const update of resolved.updates) write(update.path, update.value);
      },
      answer: (componentId, answer) => {
        if (live) return void env.client.respondToSurfaceCard(surfaceId, componentId, answer);
        const bind = byId.get(componentId)?.["bind"];
        if (typeof bind === "string") write(bind, { ...answer, at: Date.now() });
      },
    };
    const tone = activity && (activity.state === "failed" || activity.state === "refused") ? " sc-tone--negative" : "";
    return h(
      "div",
      { class: "sc-surface", "data-surface-id": clean.surfaceId, role: "group", "aria-label": clean.title ?? "Interface from the agent", "aria-busy": partial || undefined, tabindex: -1 },
      h(
        "div",
        { class: "sc-surface__body" },
        clean.title ? h("div", { class: "sc-surface__title" }, clean.title) : null,
        node(ctx, clean.root, { data }, []),
        h("div", { class: `sc-surface__status${tone}`, role: "status", "aria-live": "polite" }, activity?.message ?? ""),
      ),
    );
  },
});

function reference(env: Env, spec: SurfaceSpec, elsewhere: boolean): VNode {
  const name = spec.title ?? env.labels.surfaceFallbackName;
  const label = spec.deleted ? env.labels.surfaceRemoved(name) : elsewhere ? env.labels.surfaceBeside(name) : env.labels.surfaceUpdated(name);
  const show = () => {
    const target = document.querySelector<HTMLElement>(`[data-surface-id="${CSS.escape(spec.surfaceId)}"]`);
    target?.scrollIntoView({ block: "center" });
    target?.focus({ preventScroll: true });
  };
  return h("div", { class: "sc-surface-reference" }, h("span", null, label), spec.deleted ? null : h("button", { type: "button", class: "sc-btn sc-btn--ghost sc-btn--sm", onClick: show }, "Show"));
}

/** The surface in a card: live from the client's state, or a line pointing to where it was first shown. */
export const surfaceCard = ({ env, spec, card, partial }: CardProps<any>): VNode => {
  const carried = spec as SurfaceSpec;
  const state = env.client.store.get();
  const live = state.surfaces[carried.surfaceId];
  const current = live ?? carried;
  const origin = current.originCallId ?? carried.originCallId;
  if (!partial && origin && card.callId && card.callId !== origin) return reference(env, current, false);
  if (!partial && !current.deleted && env.surfaces?.placement?.(current) === "elsewhere") return reference(env, current, true);
  return surface({
    env,
    spec: current,
    partial: Boolean(partial) && !live,
    activity: state.surfaceActivity[carried.surfaceId],
    ...(live ? { surfaceId: carried.surfaceId } : {}),
  });
};
