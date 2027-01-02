// An interface the agent composed itself, as native views: the same sanitised component tree the web draws, with its
// data and its actions going through the client.

import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { ActivityIndicator, Image, Linking, Pressable, Switch, Text, TextInput, View, type TextStyle } from "react-native";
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
  type SurfaceCardAnswer,
  type SurfaceComponent,
  type SurfaceCondition,
  type SurfaceSpec,
} from "@supersolutions/super-harness-core";
import { useOptionalAgentClient } from "@supersolutions/super-chat-react";
import { deltaTone, enLabels, formatDelta, formatValue, type Labels } from "@supersolutions/super-chat-ui-core";
import { CardHost } from "./card.js";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";
import { SliderTrack } from "./slider.js";

export type NativeSurfacePartProps = {
  component: SurfaceComponent;
  /** Props with every binding resolved. */
  props: Record<string, unknown>;
  /** The component's children, already drawn. */
  children: ReactNode;
  /** True while the spec is still streaming: nothing may be acted on yet. */
  partial: boolean;
};

/** How surfaces are drawn: your catalogue, your own components, and which ones you draw somewhere else. */
export type SurfaceOptions = {
  catalogue?: SurfaceCatalogue;
  components?: Record<string, ComponentType<NativeSurfacePartProps>>;
  /** `"elsewhere"` for surfaces you draw yourself with `SurfaceView`: the chat leaves a line that names them. */
  placement?: (spec: SurfaceSpec) => "inline" | "elsewhere";
};

const Options = createContext<SurfaceOptions>({});

export function SurfaceProvider({ children, ...options }: SurfaceOptions & { children: ReactNode }) {
  return <Options.Provider value={options}>{children}</Options.Provider>;
}
export const useSurfaceOptions = () => useContext(Options);

type Ctx = {
  theme: ChatTheme;
  labels: Labels;
  locale?: string;
  surfaceId: string;
  byId: ReadonlyMap<string, SurfaceComponent>;
  data: Record<string, unknown>;
  partial: boolean;
  busy?: string;
  custom: NonNullable<SurfaceOptions["components"]>;
  write: (path: string, value: unknown) => void;
  press: (componentId: string, scope: BindingScope) => void;
  answer: (componentId: string, answer: Omit<SurfaceCardAnswer, "at">) => void;
};

type Part = { ctx: Ctx; component: SurfaceComponent; props: Record<string, unknown>; scope: BindingScope; trail: readonly string[] };

const STRUCTURAL = new Set(["id", "component", "children", "child", "tabs", "action", "disabledWhen", "visibleWhen", "value", "spec"]);
const INPUTS = new Set(["Field", "Select", "Toggle", "Slider", "Tabs"]);
const CONTAINERS = new Set(["Stack", "Grid", "Section", "Tabs", "List"]);
const GAPS: Record<string, number> = { none: 0, xs: 4, sm: 6, md: 10, lg: 16 };

const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
const boundPath = (component: SurfaceComponent) => (component["value"] as { $path?: string } | undefined)?.$path;
const toneColor = (theme: ChatTheme, tone: unknown) => (tone === "negative" ? theme.danger : tone === "positive" || tone === "info" ? theme.accent : theme.text);

function Unshown({ theme, message }: { theme: ChatTheme; message?: string }) {
  return <View style={{ borderWidth: 1, borderStyle: "dashed", borderColor: theme.border, borderRadius: 8, padding: 8 }}>
    <Text style={{ color: theme.muted }}>This part couldn’t be shown.{message ? ` ${message}` : ""}</Text>
  </View>;
}

const Caption = ({ ctx, children }: { ctx: Ctx; children: ReactNode }) => <Text style={{ color: ctx.theme.muted, fontSize: 13 }}>{children}</Text>;

function Press({ ctx, label, onPress, disabled, selected, tone }: { ctx: Ctx; label: string; onPress: () => void; disabled?: boolean; selected?: boolean; tone?: string }) {
  const { touchTarget } = useChatLayout();
  const { theme } = ctx;
  const filled = selected || tone === "primary";
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    style={{ minHeight: touchTarget, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: tone === "ghost" ? 0 : 1, borderColor: theme.border, backgroundColor: filled ? theme.accent : theme.surface, opacity: disabled ? 0.6 : 1 }}>
    <Text style={{ color: filled ? theme.onAccent : tone === "danger" ? theme.danger : theme.text }}>{label}</Text>
  </Pressable>;
}

function Labelled({ ctx, label, helper, children }: { ctx: Ctx; label: string; helper: string; children: ReactNode }) {
  return <View style={{ gap: 4 }}>
    <Text style={{ color: ctx.theme.text, fontWeight: "600" }}>{label}</Text>
    {children}
    {helper ? <Caption ctx={ctx}>{helper}</Caption> : null}
  </View>;
}

const childNodes = (ctx: Ctx, ids: unknown, scope: BindingScope, trail: readonly string[]): ReactNode =>
  Array.isArray(ids) ? ids.map((id: string) => <Node key={id} ctx={ctx} id={id} scope={scope} trail={trail} />) : null;

/** A number keeps what is being typed until the field is left, so "1." or "-" are not rewritten under the cursor. */
function FieldPart({ ctx, component, props }: Part) {
  const path = boundPath(component)!;
  const type = text(props["type"]) || "text";
  const [draft, setDraft] = useState<string>();
  const stored = getAt(ctx.data, path);
  const { theme } = ctx;
  return <Labelled ctx={ctx} label={text(props["label"])} helper={text(props["helper"])}>
    <TextInput accessibilityLabel={text(props["label"])} editable={!ctx.partial} multiline={type === "textarea"}
      keyboardType={type === "number" ? "decimal-pad" : "default"}
      placeholder={text(props["placeholder"]) || (type === "date" ? "YYYY-MM-DD" : undefined)} placeholderTextColor={theme.muted}
      value={draft ?? text(stored)}
      onChangeText={(raw) => {
        if (type !== "number") return ctx.write(path, raw);
        setDraft(raw);
        if (raw === "") ctx.write(path, null);
        else if (Number.isFinite(Number(raw))) ctx.write(path, Number(raw));
      }}
      onBlur={() => setDraft(undefined)}
      style={{ color: theme.text, borderWidth: 1, borderColor: theme.border, borderRadius: 8, paddingHorizontal: 10, minHeight: type === "textarea" ? 72 : 44 }} />
  </Labelled>;
}

function TabsPart({ ctx, component, props, scope, trail }: Part) {
  const tabs = (component["tabs"] as { id: string; label: string; child: string }[]).slice(0, SURFACE_LIMITS.tabs);
  const path = boundPath(component);
  const [own, setOwn] = useState<string>();
  const requested = path ? text(getAt(ctx.data, path)) : own;
  const current = tabs.find((tab) => tab.id === requested) ?? tabs[0];
  return <View style={{ gap: 8 }}>
    <View accessibilityRole="tablist" accessibilityLabel={text(props["label"]) || undefined} style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {tabs.map((tab) => <Pressable key={tab.id} accessibilityRole="tab" accessibilityState={{ selected: tab === current }}
        onPress={() => (path ? ctx.write(path, tab.id) : setOwn(tab.id))}
        style={{ paddingVertical: 8, paddingHorizontal: 12, borderBottomWidth: 2, borderColor: tab === current ? ctx.theme.accent : "transparent" }}>
        <Text style={{ color: tab === current ? ctx.theme.text : ctx.theme.muted }}>{tab.label}</Text>
      </Pressable>)}
    </View>
    {current ? <Node ctx={ctx} id={current.child} scope={scope} trail={trail} /> : null}
  </View>;
}

function CardPart({ ctx, component, scope }: Part) {
  const client = useOptionalAgentClient();
  const kind = component["kind"] as string;
  const spec = { ...(resolveSurfaceValue(component["spec"], scope) as Record<string, unknown>), kind };
  const bind = component["bind"] as string | undefined;
  const stored = bind ? (getAt(ctx.data, bind) as SurfaceCardAnswer | undefined) : undefined;
  const cardId = `${ctx.surfaceId}:${component.id}:${scope.index ?? 0}`;
  const card: Card = { id: cardId, spec: spec as Card["spec"], ...(stored ? { action: { cardId, kind, type: stored.type, value: stored.value, at: stored.at } as CardAction } : {}) };
  return <CardHost card={card} cards={client?.getConfig().cards} theme={ctx.theme} locale={ctx.locale} partial={ctx.partial}
    onRespond={ctx.partial || stored ? undefined : (action) => ctx.answer(component.id, { type: action.type, value: action.value })} />;
}

const PARTS: Record<string, ComponentType<Part>> = {
  Stack: ({ ctx, component, props, scope, trail }) => {
    const row = props["direction"] === "horizontal";
    return <View style={{ flexDirection: row ? "row" : "column", flexWrap: row && props["wrap"] === true ? "wrap" : "nowrap", gap: GAPS[text(props["gap"])] ?? GAPS.md, alignItems: row ? "center" : "stretch" }}>
      {childNodes(ctx, component["children"], scope, trail)}
    </View>;
  },
  // Two columns at most: a phone has no room for more.
  Grid: ({ ctx, component, props, scope, trail }) => <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAPS[text(props["gap"])] ?? GAPS.md }}>
    {(Array.isArray(component["children"]) ? (component["children"] as string[]) : []).map((id) => <View key={id} style={{ flexBasis: props["columns"] === 1 ? "100%" : "45%", flexGrow: 1 }}>
      <Node ctx={ctx} id={id} scope={scope} trail={trail} />
    </View>)}
  </View>,
  Section: ({ ctx, component, props, scope, trail }) => <View style={{ gap: GAPS.md }}>
    {text(props["title"]) ? <Text accessibilityRole="header" style={{ color: toneColor(ctx.theme, props["tone"]), fontWeight: "600", fontSize: 17 }}>{text(props["title"])}</Text> : null}
    {text(props["description"]) ? <Caption ctx={ctx}>{text(props["description"])}</Caption> : null}
    {childNodes(ctx, component["children"], scope, trail)}
  </View>,
  Tabs: TabsPart,
  List: ({ ctx, component, props, scope, trail }) => {
    const rows = Array.isArray(props["items"]) ? props["items"].slice(0, SURFACE_LIMITS.listItems) : [];
    if (!rows.length) return text(props["emptyText"]) ? <Caption ctx={ctx}>{text(props["emptyText"])}</Caption> : null;
    return <View style={{ gap: GAPS[text(props["gap"])] ?? GAPS.md }}>
      {rows.map((item, index) => <Node key={index} ctx={ctx} id={component["child"] as string} scope={{ data: scope.data, item, index }} trail={trail} />)}
    </View>;
  },
  Divider: ({ ctx }) => <View style={{ height: 1, backgroundColor: ctx.theme.border }} />,
  Text: ({ ctx, props }) => {
    const variant = text(props["variant"]) || "body";
    const style: TextStyle = variant === "title" ? { fontSize: 20, fontWeight: "700" } : variant === "heading" ? { fontSize: 17, fontWeight: "600" }
      : variant === "caption" ? { fontSize: 13 } : variant === "code" ? { fontFamily: "monospace" } : { fontSize: 16 };
    return <Text selectable style={[style, { color: variant === "caption" ? ctx.theme.muted : toneColor(ctx.theme, props["tone"]) }]}>{text(props["text"])}</Text>;
  },
  Metric: ({ ctx, props }) => {
    const format = { locale: ctx.locale };
    const change = typeof props["delta"] === "number" ? props["delta"] : undefined;
    return <View style={{ gap: 2 }}>
      <Caption ctx={ctx}>{text(props["label"])}</Caption>
      <Text selectable style={{ color: toneColor(ctx.theme, props["tone"]), fontSize: 24, fontWeight: "700" }}>{formatValue(props["value"], props["format"] as CardValueFormat | undefined, format)}</Text>
      {change !== undefined ? <Text style={{ color: toneColor(ctx.theme, deltaTone(change)) }}>{formatDelta(change, props["deltaFormat"] as CardValueFormat | undefined, format)}</Text> : null}
      {text(props["hint"]) ? <Caption ctx={ctx}>{text(props["hint"])}</Caption> : null}
    </View>;
  },
  Badge: ({ ctx, props }) => <Text style={{ alignSelf: "flex-start", color: toneColor(ctx.theme, props["tone"]), borderWidth: 1, borderColor: ctx.theme.border, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2, fontSize: 13 }}>{text(props["text"])}</Text>,
  Image: ({ ctx, props }) => {
    const src = safeSurfaceUrl(props["src"], "image");
    if (!src) return <Unshown theme={ctx.theme} message={ctx.labels.surfaceImageBlocked} />;
    return <View style={{ gap: 4 }}>
      <Image source={{ uri: src }} accessibilityLabel={text(props["alt"])} resizeMode="contain" style={{ width: "100%", aspectRatio: 16 / 9 }} />
      {text(props["caption"]) ? <Caption ctx={ctx}>{text(props["caption"])}</Caption> : null}
    </View>;
  },
  Link: ({ ctx, props }) => {
    const href = safeSurfaceUrl(props["href"], "link");
    return <Text accessibilityRole={href ? "link" : "text"} style={{ color: href ? ctx.theme.accent : ctx.theme.text }}
      onPress={href ? () => void Linking.openURL(href).catch(() => {}) : undefined}>{text(props["text"])}</Text>;
  },
  Field: FieldPart,
  Select: ({ ctx, component, props }) => {
    const path = boundPath(component)!;
    const options = (Array.isArray(props["options"]) ? props["options"] : []) as { value: string | number | boolean; label: string }[];
    const stored = String(getAt(ctx.data, path));
    return <Labelled ctx={ctx} label={text(props["label"])} helper={text(props["helper"])}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {options.map((option) => <Press key={String(option.value)} ctx={ctx} label={text(option.label)} disabled={ctx.partial}
          selected={String(option.value) === stored} onPress={() => ctx.write(path, option.value)} />)}
      </View>
    </Labelled>;
  },
  Toggle: ({ ctx, component, props }) => {
    const path = boundPath(component)!;
    return <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Switch accessibilityLabel={text(props["label"])} disabled={ctx.partial} value={getAt(ctx.data, path) === true} onValueChange={(next) => ctx.write(path, next)} />
        <Text style={{ color: ctx.theme.text, flex: 1 }}>{text(props["label"])}</Text>
      </View>
      {text(props["helper"]) ? <Caption ctx={ctx}>{text(props["helper"])}</Caption> : null}
    </View>;
  },
  // Dragged on the track; the − and + beside the number move it one step, which is also what a screen reader does.
  Slider: ({ ctx, component, props }) => {
    const path = boundPath(component)!;
    const min = Number(props["min"]);
    const max = Number(props["max"]);
    const step = Number(props["step"]) > 0 ? Number(props["step"]) : (max - min) / 20 || 1;
    const stored = Number(getAt(ctx.data, path));
    const current = Number.isFinite(stored) ? stored : min;
    const to = (next: number) => ctx.write(path, Number(Math.min(max, Math.max(min, next)).toFixed(6)));
    return <Labelled ctx={ctx} label={text(props["label"])} helper={text(props["helper"])}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }} accessibilityRole="adjustable"
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) => to(current + (event.nativeEvent.actionName === "increment" ? step : -step))}>
        <Press ctx={ctx} label="−" disabled={ctx.partial || current <= min} onPress={() => to(current - step)} />
        <Text style={{ color: ctx.theme.text, flex: 1, textAlign: "center" }}>{formatValue(current, (props["format"] as CardValueFormat | undefined) ?? "number", { locale: ctx.locale })}</Text>
        <Press ctx={ctx} label="+" disabled={ctx.partial || current >= max} onPress={() => to(current + step)} />
      </View>
      <SliderTrack value={current} min={min} max={max} step={step} disabled={ctx.partial} theme={ctx.theme} onChange={to} />
    </Labelled>;
  },
  Button: ({ ctx, component, props, scope }) => {
    const busy = ctx.busy === component.id;
    const blocked = component["disabledWhen"] ? evaluateSurfaceCondition(component["disabledWhen"] as SurfaceCondition, scope) : false;
    return <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Press ctx={ctx} label={text(props["label"])} tone={text(props["variant"])} disabled={ctx.partial || busy || blocked}
        onPress={() => ctx.press(component.id, scope)} />
      {busy ? <ActivityIndicator color={ctx.theme.accent} /> : null}
    </View>;
  },
  Card: CardPart,
};

function Node({ ctx, id, scope, trail }: { ctx: Ctx; id: string; scope: BindingScope; trail: readonly string[] }): ReactNode {
  const component = ctx.byId.get(id);
  if (!component) return ctx.partial ? <ActivityIndicator color={ctx.theme.muted} /> : <Unshown theme={ctx.theme} />;
  if (trail.includes(id) || trail.length >= SURFACE_LIMITS.depth) return <Unshown theme={ctx.theme} />;
  if (component.visibleWhen && !evaluateSurfaceCondition(component.visibleWhen, scope)) return null;
  const props: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(component)) {
    if (STRUCTURAL.has(key) && !(key === "value" && !INPUTS.has(component.component))) continue;
    props[key] = resolveSurfaceValue(v, scope);
  }
  const next = [...trail, id];
  if (Object.hasOwn(PARTS, component.component)) {
    const Drawn = PARTS[component.component]!;
    // A half-written input has no binding yet.
    if (ctx.partial && INPUTS.has(component.component) && !CONTAINERS.has(component.component) && !boundPath(component)) return <ActivityIndicator color={ctx.theme.muted} />;
    return <Drawn ctx={ctx} component={component} props={props} scope={scope} trail={next} />;
  }
  const Own = Object.hasOwn(ctx.custom, component.component) ? ctx.custom[component.component] : undefined;
  if (!Own) return <Unshown theme={ctx.theme} message={ctx.labels.surfaceNoRenderer(String(component.component))} />;
  return <Own component={component} props={props} partial={ctx.partial}>{childNodes(ctx, component["children"], scope, next)}</Own>;
}

export type SurfaceViewProps = {
  spec: SurfaceSpec;
  /** Set for a surface the client holds: writes, presses and answers go to it. */
  surfaceId?: string;
  partial?: boolean;
  theme?: ChatTheme;
  locale?: string;
  labels?: Labels;
};

const noActivity = () => undefined;
const noSubscription = () => () => {};

export function SurfaceView({ spec, surfaceId, partial = false, theme: given, locale, labels = enLabels }: SurfaceViewProps) {
  const theme = useChatTheme(given);
  const options = useSurfaceOptions();
  const client = useOptionalAgentClient();
  const activity = useSyncExternalStore(
    client ? client.store.subscribe : noSubscription,
    client && surfaceId ? () => client.store.get().surfaceActivity[surfaceId] : noActivity,
    noActivity,
  );
  const catalogue = useMemo(() => options.catalogue ?? client?.getConfig().surfaceCatalogue ?? new SurfaceCatalogue({ cards: client?.getConfig().cards }), [options.catalogue, client]);
  const clean = useMemo(() => sanitizeSurfaceSpec(spec, catalogue), [spec, catalogue]);
  const [local, setLocal] = useState<Record<string, unknown>>(() => (findUnsafe(spec.data) ? {} : spec.data));
  useEffect(() => setLocal(findUnsafe(spec.data) ? {} : spec.data), [spec.data]);

  if (spec.deleted) return <Text style={{ color: theme.muted }}>{labels.surfaceRemoved(spec.title ?? labels.surfaceFallbackName)}</Text>;
  if (spec.expired) return <Text style={{ color: theme.muted }}>This interface expired from saved history. Ask the agent to rebuild it.</Text>;

  const live = surfaceId !== undefined && !partial && client !== null;
  const data = live ? spec.data : local;
  const byId = new Map(clean.components.map((c) => [c.id, c]));
  const write = (path: string, value: unknown) => {
    if (live) client.setSurfaceData(surfaceId, path, value);
    else setLocal((before) => setAt(before, path, value) ?? before);
  };
  const ctx: Ctx = {
    theme,
    labels,
    locale,
    surfaceId: clean.surfaceId,
    byId,
    data,
    partial,
    busy: !partial && (activity?.state === "running" || activity?.state === "queued") ? activity.componentId : undefined,
    custom: options.components ?? {},
    write,
    press: (componentId, scope) => {
      if (live) return void client.dispatchSurfaceAction(surfaceId, componentId, { item: scope.item, index: scope.index });
      const action = byId.get(componentId)?.["action"] as SurfaceAction | undefined;
      const resolved = action ? resolveSurfaceAction(action, { ...scope, data }) : undefined;
      if (resolved?.type === "set") for (const update of resolved.updates) write(update.path, update.value);
    },
    answer: (componentId, answer) => {
      if (live) return void client.respondToSurfaceCard(surfaceId, componentId, answer);
      const bind = byId.get(componentId)?.["bind"];
      if (typeof bind === "string") write(bind, { ...answer, at: Date.now() });
    },
  };
  return <View accessibilityLabel={clean.title} style={{ gap: 10 }}>
    {clean.title ? <Text accessibilityRole="header" style={{ color: theme.text, fontWeight: "700", fontSize: 17 }}>{clean.title}</Text> : null}
    <Node ctx={ctx} id={clean.root} scope={{ data }} trail={[]} />
    {activity && (activity.state === "failed" || activity.state === "refused")
      ? <Text accessibilityRole="alert" style={{ color: theme.danger }}>{activity.message ?? activity.state}</Text>
      : null}
  </View>;
}

/** The surface in a card: live from the client's state, or a line pointing to where it was first shown. */
export function SurfaceCard({ card, theme, partial = false, locale }: { card: Card; theme: ChatTheme; partial?: boolean; locale?: string }) {
  const client = useOptionalAgentClient();
  const options = useSurfaceOptions();
  const carried = card.spec as unknown as SurfaceSpec;
  const live = useSyncExternalStore(
    client ? client.store.subscribe : noSubscription,
    client ? () => client.store.get().surfaces[carried.surfaceId] : noActivity,
    noActivity,
  );
  const current = live ?? carried;
  const origin = current.originCallId ?? carried.originCallId;
  const name = current.title ?? enLabels.surfaceFallbackName;
  if (!partial && origin && card.callId && card.callId !== origin) return <Text style={{ color: theme.muted }}>{enLabels.surfaceUpdated(name)}</Text>;
  if (!partial && !current.deleted && options.placement?.(current) === "elsewhere") return <Text style={{ color: theme.muted }}>{enLabels.surfaceBeside(name)}</Text>;
  return <SurfaceView spec={current} surfaceId={live && !partial ? carried.surfaceId : undefined} partial={partial && !live} theme={theme} locale={locale} />;
}
