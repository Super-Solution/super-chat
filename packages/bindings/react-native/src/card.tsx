import { Component, createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View, useColorScheme } from "react-native";
import { BUILTIN_CARDS, CardRegistry, type BuiltinCard, type Card, type CardAction, type CardKindDefinition } from "@supersolutions/super-harness-core";
import { useOptionalAgentClient } from "@supersolutions/super-chat-react";
import { DARK_THEME, LIGHT_THEME, useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";
import { Interactive } from "./interactive.js";
import { Markdown } from "./markdown.js";
import { SurfaceCard } from "./surface.js";
import { Chart } from "./chart.js";
import { Media, type RenderCardMedia } from "./media.js";
import { Funnel, Gauge } from "./metric.js";
import { nativeCardLabels, type NativeCardLabels } from "./native-card-labels.js";
import { CardActions, CardHandlersContext, CitationItems, DiffView, EmailDraft, Folded, StatItems, TableView, type CardHandlers, type CardWords } from "./card-tools.js";
import { nativeLabels } from "./labels.js";
import { CardSourceBar, useCardSource } from "./source.js";
import { createNativeCardProps, resolveCardRules, type NativeCardPresentation, type NativeCardProps, type NativeCardRenderer, type NativeCardResponse } from "./native-card-contract.js";
import { QuoteContext, QuotePicker } from "./quote.js";

type Respond = (action: Omit<CardAction, "at">) => void;
export type CardViewProps = {
  card: Card;
  theme: ChatTheme;
  partial: boolean;
  respond?: (reply: NativeCardResponse) => void;
};

const Registry = createContext<ReadonlyMap<string, NativeCardRenderer>>(new Map());
const MediaRenderer = createContext<RenderCardMedia | undefined>(undefined);
const Cards = createContext<CardRegistry | null>(null);
const validators = new Map(BUILTIN_CARDS.map(definition => [definition.kind, definition]));
// Made on first use: a statement that runs at load cannot be dropped by a bundler.
let builtins: CardRegistry | undefined;
const supported = new Set([
  "markdown", "callout", "table", "code", "stats", "keyvalue", "timeline", "progress", "checklist", "citations",
  "document", "email", "comparison", "funnel", "gauge", "tree", "diff", "chart", "media",
]);

export function CardRegistryProvider({ renderers, renderMedia, cards, onCopy, onSendEmail, children }: CardHandlers & {
  renderers: readonly NativeCardRenderer[];
  /** Draw media from a trusted app source. Return null to use the built-in preview. */
  renderMedia?: RenderCardMedia;
  /**
   * The card registry plugin and custom kinds were registered in, so their validator and `interactive` flag apply
   * here as on the web. Defaults to the agent client's.
   */
  cards?: CardRegistry;
  children: ReactNode;
}) {
  const registry = useMemo(() => {
    const map = new Map<string, NativeCardRenderer>();
    for (const renderer of renderers) {
      if (map.has(renderer.kind)) throw new Error(`Duplicate native card renderer: ${renderer.kind}`);
      map.set(renderer.kind, renderer);
    }
    return map;
  }, [renderers]);
  const handlers = useMemo(() => ({ ...(onCopy ? { onCopy } : {}), ...(onSendEmail ? { onSendEmail } : {}) }), [onCopy, onSendEmail]);
  const tree = <Registry.Provider value={registry}><MediaRenderer.Provider value={renderMedia}>
    <CardHandlersContext.Provider value={handlers}>{children}</CardHandlersContext.Provider>
  </MediaRenderer.Provider></Registry.Provider>;
  return cards ? <Cards.Provider value={cards}>{tree}</Cards.Provider> : tree;
}

/** Quote some of a document card's sentences, where the thread around it can take a quote. */
function PickFromDocument({ theme, text }: { theme: ChatTheme; text: string }) {
  const actions = useContext(QuoteContext);
  const layout = useChatLayout();
  const [open, setOpen] = useState(false);
  if (!actions) return null;
  return <>
    <Pressable accessibilityRole="button" onPress={() => setOpen(true)} style={{ minHeight: layout.touchTarget, alignSelf: "flex-start", justifyContent: "center" }}>
      <Text style={{ color: theme.accent }}>{actions.words.pick}</Text>
    </Pressable>
    {open ? <QuotePicker text={text} actions={actions} theme={theme} onClose={() => setOpen(false)} /> : null}
  </>;
}

class CardBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

type DisplayCode = "card.invalid" | "card.failed" | "card.expired" | "card.unsupported";
const noticeKeys = {
  "card.invalid": "invalid",
  "card.failed": "failed",
  "card.expired": "expired",
  "card.unsupported": "unsupported",
} as const satisfies Record<DisplayCode, keyof NativeCardLabels>;

function CardNotice({ card, theme, code, label }: { card: Card; theme: ChatTheme; code: DisplayCode; label: string }) {
  const title = typeof card.spec === "object" && card.spec !== null && "title" in card.spec && typeof card.spec.title === "string"
    ? card.spec.title : null;
  const alternative = typeof card.spec === "object" && card.spec !== null && "alt" in card.spec ? card.spec.alt : undefined;
  return <View accessibilityRole="alert" style={{ gap: 4 }}>
    {title ? <Text style={{ color: theme.text, fontWeight: "600" }}>{title}</Text> : null}
    {typeof alternative === "string" ? <Text style={{ color: theme.text }}>{alternative}</Text> : null}
    <Text style={{ color: theme.muted }}>{label} [{code}]</Text>
  </View>;
}

export function CardHost({ card, cards, theme, mode, locale, placement, partial = false, onRespond, registerRef, notices }: {
  card: Card;
  /** The registry to take non-built-in kinds' validator and `interactive` flag from. Defaults to the provider's, then the client's. */
  cards?: CardRegistry;
  theme?: ChatTheme;
  mode?: NativeCardPresentation["theme"];
  locale?: string;
  placement?: NativeCardPresentation["placement"];
  partial?: boolean;
  onRespond?: Respond;
  registerRef?: NativeCardProps["registerRef"];
  notices?: Partial<Record<DisplayCode, string>>;
}) {
  const colors = useChatTheme(theme);
  const scheme = useColorScheme();
  const resolvedMode = mode ?? (theme === DARK_THEME ? "dark" : theme === LIGHT_THEME ? "light" : scheme === "dark" ? "dark" : "light");
  const registry = useContext(Registry);
  const kind = card.spec?.kind;
  const provided = useContext(Cards);
  const client = useOptionalAgentClient();
  const custom = registry.get(kind);
  const known = cards ?? provided ?? client?.getConfig().cards;
  const definition = resolveCardRules(kind, validators, known, custom);
  const binding = useCardSource(card, known ?? (builtins ??= new CardRegistry(BUILTIN_CARDS)), !partial && !card.expired);
  const shown = binding ? { ...card, spec: binding.spec } : card;
  const Renderer = custom?.Component;
  const labels = nativeCardLabels(locale);
  const notice = (code: DisplayCode) => <CardNotice card={card} theme={colors} code={code} label={notices?.[code] ?? labels[noticeKeys[code]]} />;
  return <View style={{ borderColor: colors.border, borderWidth: 1, borderRadius: 12, padding: 12 }}>
    <CardBoundary key={`${card.id}:${partial}`} fallback={notice("card.failed")}>
      <CardContent card={shown} theme={colors} mode={resolvedMode} locale={locale} placement={placement} partial={partial}
        onRespond={onRespond} registerRef={registerRef} definition={definition} Renderer={Renderer} notice={notice} labels={labels} />
      {binding ? <CardSourceBar binding={binding} theme={colors} words={nativeLabels(locale)} /> : null}
    </CardBoundary>
  </View>;
}

function CardContent({ definition, Renderer, notice, card, theme, mode, locale, placement, partial, onRespond, registerRef, labels }: Omit<CardViewProps, "respond"> & {
  mode: NativeCardPresentation["theme"];
  locale?: string;
  placement?: NativeCardPresentation["placement"];
  onRespond?: Respond;
  registerRef?: NativeCardProps["registerRef"];
  definition?: Pick<CardKindDefinition, "validate" | "interactive">;
  Renderer?: NativeCardRenderer["Component"];
  notice: (code: DisplayCode) => ReactNode;
  labels: NativeCardLabels;
}) {
  const kind = card.spec?.kind;
  if (card.expired) return notice("card.expired");
  if (!kind) return notice("card.invalid");
  // A surface is checked part by part against its catalogue, not as one card.
  if (kind === "surface" && !Renderer) return <SurfaceCard card={card} theme={theme} partial={partial} locale={locale} />;
  if (!definition) return notice("card.unsupported");
  if (!definition.validate(card.spec).ok) return notice("card.invalid");
  const props = createNativeCardProps({ card, theme, mode, locale, placement, partial, interactive: definition.interactive, onRespond, registerRef });
  if (Renderer) return <Renderer {...props} />;
  const spec = card.spec as BuiltinCard;
  if (spec.kind === "choice" || spec.kind === "form" || spec.kind === "confirm" || spec.kind === "editreview") {
    return <Interactive card={card} theme={theme} partial={partial} respond={props.context.respond} spec={spec} />;
  }
  return supported.has(kind)
    ? <Builtin spec={spec} theme={theme} labels={labels} words={{ ...nativeLabels(locale), share: labels.share, shareFailed: labels.shareFailed, sendFailed: labels.sendFailed }} cardId={card.id} partial={partial} locale={locale} />
    : notice("card.unsupported");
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

function Builtin({ spec, theme, labels, words, cardId, partial, locale }: {
  spec: BuiltinCard;
  theme: ChatTheme;
  labels: NativeCardLabels;
  words: CardWords;
  cardId: string;
  partial: boolean;
  locale?: string;
}) {
  const renderMedia = useContext(MediaRenderer);
  const ink = { color: theme.text };
  let content: ReactNode;
  switch (spec.kind) {
    case "markdown":
    case "callout":
      content = <>
        <Markdown text={spec.body} theme={theme} />
        {spec.kind === "markdown" && !partial ? <CardActions theme={theme} words={words} title={spec.title} text={() => spec.body} /> : null}
      </>;
      break;
    case "code":
      content = <>
        <Folded text={spec.code} theme={theme} words={words}>{(shown) => <ScrollView horizontal>
          <Text selectable style={{ ...ink, fontFamily: "monospace" }}>{shown}</Text>
        </ScrollView>}</Folded>
        {partial ? null : <CardActions theme={theme} words={words} title={spec.title} text={() => spec.code} />}
      </>;
      break;
    case "table":
      content = <TableView spec={spec} theme={theme} words={words} partial={partial} />;
      break;
    case "stats":
    case "keyvalue":
      content = <StatItems spec={spec} theme={theme} />;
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
      content = <CitationItems spec={spec} cardId={cardId} theme={theme} locale={locale} />;
      break;
    case "document":
      content = <>
        <Folded text={spec.markdown} theme={theme} words={words}>{(shown) => <Markdown text={shown} theme={theme} />}</Folded>
        {partial ? null : <CardActions theme={theme} words={words} title={spec.title} text={() => spec.markdown} />}
        {partial ? null : <PickFromDocument theme={theme} text={spec.markdown} />}
      </>;
      break;
    case "email":
      content = <EmailDraft spec={spec} theme={theme} words={words} partial={partial} />;
      break;
    case "comparison":
      content = <Builtin theme={theme} labels={labels} words={words} cardId={cardId} partial={partial} locale={locale} spec={{
        kind: "table",
        columns: [{ key: "criterion", label: "Criterion" }, ...spec.options.map(option => ({ key: option.id, label: option.label }))],
        rows: spec.criteria.map(criterion => ({ ...criterion.values, criterion: criterion.label })),
      }} />;
      break;
    case "funnel":
      content = <Funnel spec={spec} theme={theme} labels={labels} />;
      break;
    case "gauge":
      content = <Gauge spec={spec} theme={theme} labels={labels} />;
      break;
    case "chart":
      content = <Chart spec={spec} theme={theme} labels={labels} />;
      break;
    case "media":
      content = <Media spec={spec} theme={theme} labels={labels} renderMedia={renderMedia} />;
      break;
    case "tree":
      content = <Tree nodes={spec.nodes} theme={theme} />;
      break;
    case "diff":
      content = <DiffView spec={spec} theme={theme} words={words} />;
      break;
  }
  return <View style={{ gap: 6 }}>
    {"title" in spec && spec.title ? <Text accessibilityRole="header" style={{ ...ink, fontWeight: "600" }}>{spec.title}</Text> : null}
    {content}
  </View>;
}
