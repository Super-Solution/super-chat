import { Component, createContext, useContext, useMemo, type ComponentType, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { BUILTIN_CARDS, type BuiltinCard, type Card, type CardAction, type CardKindDefinition } from "@supersolutions/super-chat-core";
import { useChatTheme, type ChatTheme } from "./theme.js";
import { Interactive } from "./interactive.js";

type Reply = Omit<CardAction, "at" | "kind" | "cardId" | "callId">;
export type NativeCardProps = {
  card: Card;
  theme: ChatTheme;
  partial: boolean;
  respond?: (reply: Reply) => void;
};

/** Candidate native renderer contract. Hosts supply the same validator used for the wire kind. */
export type NativeCardRenderer = Pick<CardKindDefinition, "kind" | "validate" | "interactive"> & {
  Component: ComponentType<NativeCardProps>;
};

const Registry = createContext<ReadonlyMap<string, NativeCardRenderer>>(new Map());
const validators = new Map(BUILTIN_CARDS.map(definition => [definition.kind, definition]));
const supported = new Set([
  "markdown", "callout", "table", "code", "stats", "keyvalue", "timeline", "progress", "checklist", "citations",
  "document", "email", "comparison", "funnel", "gauge", "tree", "diff",
]);

export function CardRegistryProvider({ renderers, children }: { renderers: readonly NativeCardRenderer[]; children: ReactNode }) {
  const registry = useMemo(() => {
    const map = new Map<string, NativeCardRenderer>();
    for (const renderer of renderers) {
      if (map.has(renderer.kind)) throw new Error(`Duplicate native card renderer: ${renderer.kind}`);
      map.set(renderer.kind, renderer);
    }
    return map;
  }, [renderers]);
  return <Registry.Provider value={registry}>{children}</Registry.Provider>;
}

class CardBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

type DisplayCode = "card.invalid" | "card.failed" | "card.expired" | "card.unsupported";
const labels: Record<DisplayCode, string> = {
  "card.invalid": "This card contains invalid data.",
  "card.failed": "This card could not be displayed.",
  "card.expired": "This card is no longer available.",
  "card.unsupported": "This card is not supported here yet.",
};

function CardNotice({ card, theme, code, label }: { card: Card; theme: ChatTheme; code: DisplayCode; label?: string }) {
  const title = typeof card.spec === "object" && card.spec !== null && "title" in card.spec && typeof card.spec.title === "string"
    ? card.spec.title : null;
  const alternative = typeof card.spec === "object" && card.spec !== null && "alt" in card.spec ? card.spec.alt : undefined;
  return <View accessibilityRole="alert" style={{ gap: 4 }}>
    {title ? <Text style={{ color: theme.text, fontWeight: "600" }}>{title}</Text> : null}
    {typeof alternative === "string" ? <Text style={{ color: theme.text }}>{alternative}</Text> : null}
    <Text style={{ color: theme.muted }}>{label ?? labels[code]} [{code}]</Text>
  </View>;
}

export function CardHost({ card, theme, partial = false, onRespond, notices }: {
  card: Card;
  theme?: ChatTheme;
  partial?: boolean;
  onRespond?: (action: Omit<CardAction, "at">) => void;
  notices?: Partial<Record<DisplayCode, string>>;
}) {
  const colors = useChatTheme(theme);
  const registry = useContext(Registry);
  const kind = card.spec?.kind;
  const custom = registry.get(kind);
  const definition = validators.get(kind) ?? custom;
  const Renderer = custom?.Component;
  const notice = (code: DisplayCode) => <CardNotice card={card} theme={colors} code={code} label={notices?.[code]} />;
  const respond = onRespond && !partial && !card.action && definition?.interactive
    ? (reply: Reply) => onRespond({ ...reply, cardId: card.id, callId: card.callId, kind }) : undefined;
  const props = { card, theme: colors, partial, respond };
  return <View style={{ borderColor: colors.border, borderWidth: 1, borderRadius: 12, padding: 12 }}>
    <CardBoundary key={`${card.id}:${partial}`} fallback={notice("card.failed")}>
      <CardContent {...props} definition={definition} Renderer={Renderer} notice={notice} />
    </CardBoundary>
  </View>;
}

function CardContent({ definition, Renderer, notice, ...props }: NativeCardProps & {
  definition?: Pick<CardKindDefinition, "validate">;
  Renderer?: ComponentType<NativeCardProps>;
  notice: (code: DisplayCode) => ReactNode;
}) {
  const { card, theme } = props;
  const kind = card.spec?.kind;
  if (card.expired) return notice("card.expired");
  if (!kind) return notice("card.invalid");
  if (!definition) return notice("card.unsupported");
  if (!definition.validate(card.spec).ok) return notice("card.invalid");
  if (Renderer) return <Renderer {...props} />;
  const spec = card.spec as BuiltinCard;
  if (spec.kind === "choice" || spec.kind === "form" || spec.kind === "confirm" || spec.kind === "editreview") {
    return <Interactive {...props} spec={spec} />;
  }
  return supported.has(kind) ? <Builtin spec={spec} theme={theme} /> : notice("card.unsupported");
}

function cell(value: unknown): string {
  if (value == null) return "—";
  if (typeof value === "string") return value;
  return JSON.stringify(value) ?? String(value);
}

function Tree({ nodes, theme, depth = 0 }: { nodes: Extract<BuiltinCard, { kind: "tree" }>["nodes"]; theme: ChatTheme; depth?: number }) {
  return <View style={{ gap: 4 }}>
    {nodes.map((node, index) => <View key={index} style={{ paddingLeft: depth > 0 && depth < 7 ? 12 : 0, gap: 4 }}>
      <Text selectable style={{ color: theme.text }}>{node.label}</Text>
      {node.detail && <Text style={{ color: theme.muted }}>{node.detail}</Text>}
      {node.children && <Tree nodes={node.children} theme={theme} depth={depth + 1} />}
    </View>)}
  </View>;
}

function Builtin({ spec, theme }: { spec: BuiltinCard; theme: ChatTheme }) {
  const ink = { color: theme.text };
  let content: ReactNode;
  switch (spec.kind) {
    case "markdown":
    case "callout":
      content = <Text selectable style={ink}>{spec.body}</Text>;
      break;
    case "code":
      content = <ScrollView horizontal><Text selectable style={ink}>{spec.code}</Text></ScrollView>;
      break;
    case "table":
      content = <>
        {spec.caption && <Text style={{ color: theme.muted }}>{spec.caption}</Text>}
        <ScrollView horizontal>
          <View>
            <View style={{ flexDirection: "row" }}>
              {spec.columns.map(column => <Text key={column.key} style={{ ...ink, width: 132, padding: 6, fontWeight: "700" }}>{column.label}</Text>)}
            </View>
            {spec.rows.map((row, index) => <View key={index} style={{ flexDirection: "row", borderTopWidth: 1, borderColor: theme.border }}>
              {spec.columns.map(column => <Text selectable key={column.key} style={{ ...ink, width: 132, padding: 6 }}>{cell(row[column.key])}</Text>)}
            </View>)}
          </View>
        </ScrollView>
      </>;
      break;
    case "stats":
    case "keyvalue":
      content = spec.items.map((item, index) => <Text selectable key={index} style={ink}>
        {item.label} · {cell(item.value)}{"delta" in item && item.delta != null ? ` (${item.delta})` : ""}
        {"hint" in item && item.hint ? `\n${item.hint}` : ""}
      </Text>);
      break;
    case "timeline":
      content = spec.events.map((event, index) => <Text selectable key={index} style={ink}>
        {event.at} · {event.label}{event.detail ? `\n${event.detail}` : ""}
      </Text>);
      break;
    case "progress":
      content = spec.steps.map((step, index) => <Text key={index} style={ink}>
        {step.label} · {step.status}{step.detail ? `\n${step.detail}` : ""}
      </Text>);
      break;
    case "checklist":
      content = spec.items.map((item, index) => <Text key={index} style={ink}>
        {item.label} · {item.status}{item.detail ? `\n${item.detail}` : ""}
      </Text>);
      break;
    case "citations":
      content = spec.items.map((item, index) => <Text selectable key={index} style={ink}>
        {[item.title, item.source, item.date, item.locator].filter(value => value != null && value !== "").join(" · ")}
        {item.snippet ? `\n${item.snippet}` : ""}{item.url ? `\n${item.url}` : ""}
      </Text>);
      break;
    case "document":
      content = <Text selectable style={ink}>{spec.markdown}</Text>;
      break;
    case "email":
      content = <>
        <Text selectable style={ink}>{spec.subject}</Text>
        <Text selectable style={ink}>To: {spec.to.join(", ")}</Text>
        {spec.cc?.length ? <Text selectable style={ink}>Cc: {spec.cc.join(", ")}</Text> : null}
        {spec.bcc?.length ? <Text selectable style={ink}>Bcc: {spec.bcc.join(", ")}</Text> : null}
        <Text selectable style={ink}>{spec.body}</Text>
      </>;
      break;
    case "comparison":
      content = <Builtin theme={theme} spec={{
        kind: "table",
        columns: [{ key: "criterion", label: "Criterion" }, ...spec.options.map(option => ({ key: option.id, label: option.label }))],
        rows: spec.criteria.map(criterion => ({ ...criterion.values, criterion: criterion.label })),
      }} />;
      break;
    case "funnel":
      content = spec.stages.map((stage, index) => <Text selectable key={index} style={ink}>
        {stage.label} · {stage.value}{stage.note ? `\n${stage.note}` : ""}
      </Text>);
      break;
    case "gauge":
      content = <>
        <Text selectable style={ink}>{spec.label ? `${spec.label} · ` : ""}{spec.value}</Text>
        {spec.min != null && spec.max != null ? <Text style={{ color: theme.muted }}>{spec.min}–{spec.max}</Text> : null}
        {spec.bands?.map((band, index) => <Text key={index} style={ink}>{band.label} · {band.from}–{band.to}</Text>)}
      </>;
      break;
    case "tree":
      content = <Tree nodes={spec.nodes} theme={theme} />;
      break;
    case "diff":
      content = <>
        <Text accessibilityRole="header" style={{ color: theme.danger }}>Before</Text>
        <ScrollView horizontal><Text selectable style={ink}>{spec.before}</Text></ScrollView>
        <Text accessibilityRole="header" style={ink}>After</Text>
        <ScrollView horizontal><Text selectable style={ink}>{spec.after}</Text></ScrollView>
      </>;
      break;
  }
  return <View style={{ gap: 6 }}>
    {"title" in spec && spec.title ? <Text accessibilityRole="header" style={{ ...ink, fontWeight: "600" }}>{spec.title}</Text> : null}
    {content}
  </View>;
}
