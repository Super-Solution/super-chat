// Every card kind a registry knows, each drawn live from a sample, with the spec that made it and a replay of the card
// arriving. For your own design review or development screens.

import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { BUILTIN_CARDS, CardRegistry, parsePartialJson, type CardAction, type CardKindDefinition, type CardSpec } from "@supersolutions/super-harness-core";
import { useOptionalAgentClient } from "@supersolutions/super-chat-react";
import { CardHost } from "./card.js";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";

export type CardCatalogLabels = {
  interactive: string;
  refreshable: string;
  custom: string;
  spec: string;
  replay: string;
  noSample: string;
  readOnly: string;
  asks: string;
};

const EN: CardCatalogLabels = {
  interactive: "Interactive", refreshable: "Refreshable", custom: "Custom", spec: "Spec",
  replay: "Replay streaming", noSample: "No sample for this kind yet.", readOnly: "Show information", asks: "Ask the person",
};

export const ZH_TW_CATALOG_LABELS: CardCatalogLabels = {
  interactive: "互動", refreshable: "可更新", custom: "自定義", spec: "Spec",
  replay: "重播串流", noSample: "這個種類還沒有範例。", readOnly: "呈現資訊", asks: "詢問使用者",
};

export type CardCatalogProps = {
  /** A sample spec (or several) per kind. */
  samples?: Readonly<Record<string, CardSpec | readonly CardSpec[]>>;
  /** Which kinds to show, in this order. Default: every kind in the registry, read-only ones first. */
  kinds?: readonly string[];
  /** Defaults to the agent client's registry, then the built-in kinds. */
  registry?: CardRegistry;
  /** Receives what the person does with an interactive sample. Without it, those samples are read-only. */
  respond?: (action: Omit<CardAction, "at">) => void;
  showSpec?: boolean;
  replay?: boolean;
  labels?: Partial<CardCatalogLabels>;
  theme?: ChatTheme;
  locale?: string;
};

const REPLAY_FRAMES = 36;
const REPLAY_TICK_MS = 45;

const asList = (given: CardSpec | readonly CardSpec[] | undefined): readonly CardSpec[] => (given === undefined ? [] : Array.isArray(given) ? given : [given as CardSpec]);

function Link({ label, onPress, theme, disabled, expanded }: { label: string; onPress: () => void; theme: ChatTheme; disabled?: boolean; expanded?: boolean }) {
  const { touchTarget } = useChatLayout();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, expanded }} disabled={disabled} onPress={onPress}
    style={{ minHeight: touchTarget, justifyContent: "center", paddingRight: 16, opacity: disabled ? 0.5 : 1 }}>
    <Text style={{ color: theme.accent }}>{label}</Text>
  </Pressable>;
}

function Sample({ id, spec, definition, registry, words, theme, locale, respond, showSpec, replay }: {
  id: string;
  spec: CardSpec;
  definition: CardKindDefinition;
  registry: CardRegistry;
  words: CardCatalogLabels;
  theme: ChatTheme;
} & Pick<CardCatalogProps, "locale" | "respond" | "showSpec" | "replay">) {
  // `undefined`: not replaying. `null`: replaying with nothing to draw yet.
  const [frame, setFrame] = useState<CardSpec | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  useEffect(() => () => clearInterval(timer.current), []);
  const start = () => {
    clearInterval(timer.current);
    const text = JSON.stringify(spec);
    const step = Math.max(1, Math.ceil(text.length / REPLAY_FRAMES));
    let at = 0;
    setFrame(null);
    timer.current = setInterval(() => {
      at += step;
      if (at >= text.length) {
        clearInterval(timer.current);
        setFrame(undefined);
      } else setFrame(registry.partial(parsePartialJson(text.slice(0, at)).value) ?? null);
    }, REPLAY_TICK_MS);
  };
  const card = { id, spec, ...(definition.interactive ? { callId: id } : {}) };
  return <View style={{ gap: 6 }}>
    {frame === undefined
      ? <CardHost card={card} cards={registry} theme={theme} locale={locale} onRespond={definition.interactive ? respond : undefined} />
      : frame ? <CardHost card={{ id, spec: frame }} cards={registry} theme={theme} locale={locale} partial />
        : <Text style={{ color: theme.muted }}>…</Text>}
    <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
      {replay !== false ? <Link theme={theme} label={words.replay} onPress={start} disabled={frame !== undefined} /> : null}
      {showSpec !== false ? <Link theme={theme} label={words.spec} expanded={open} onPress={() => setOpen((was) => !was)} /> : null}
    </View>
    {open ? <ScrollView horizontal><Text selectable style={{ color: theme.muted, fontFamily: "monospace", fontSize: 12 }}>{JSON.stringify(spec, null, 2)}</Text></ScrollView> : null}
  </View>;
}

export function CardCatalog({ samples = {}, kinds, registry: given, respond, showSpec, replay, labels, theme: chosen, locale }: CardCatalogProps) {
  const client = useOptionalAgentClient();
  const theme = useChatTheme(chosen);
  const layout = useChatLayout();
  const words = { ...(locale && /^zh[-_](hant|tw|hk|mo)/i.test(locale) ? ZH_TW_CATALOG_LABELS : EN), ...labels };
  const registry = useMemo(() => given ?? client?.getConfig().cards ?? new CardRegistry(BUILTIN_CARDS), [given, client]);
  const builtin = useMemo(() => new Set(BUILTIN_CARDS.map((definition) => definition.kind as string)), []);
  const all = kinds ? kinds.map((kind) => registry.get(kind)).filter((d): d is CardKindDefinition => Boolean(d)) : registry.list();
  const groups: [string, readonly CardKindDefinition[]][] = kinds
    ? [["", all]]
    : [[words.readOnly, all.filter((d) => !d.interactive)], [words.asks, all.filter((d) => d.interactive)]];
  const tag = (text: string) => <Text key={text} style={{ color: theme.muted, fontSize: 12, borderWidth: 1, borderColor: theme.border, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>{text}</Text>;
  return <ScrollView style={{ flex: 1, backgroundColor: theme.surface }} contentContainerStyle={{ padding: layout.gutter, gap: 16 }} keyboardShouldPersistTaps="handled">
    {groups.map(([heading, definitions]) => definitions.length ? <View key={heading || "all"} style={{ gap: 16 }}>
      {heading ? <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 18, fontWeight: "700" }}>{heading}</Text> : null}
      {definitions.map((definition) => {
        const list = asList(samples[definition.kind]);
        return <View key={definition.kind} style={{ gap: 6 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontWeight: "600" }}>{definition.kind}</Text>
            {definition.interactive ? tag(words.interactive) : null}
            {definition.bindable ? tag(words.refreshable) : null}
            {builtin.has(definition.kind) ? null : tag(words.custom)}
          </View>
          <Text style={{ color: theme.muted, fontSize: 13 }}>{definition.summary}</Text>
          {list.length
            ? list.map((spec, index) => <Sample key={index} id={`catalog-${definition.kind}-${index}`} spec={spec} definition={definition} registry={registry}
              words={words} theme={theme} locale={locale} respond={respond} showSpec={showSpec} replay={replay} />)
            : <Text style={{ color: theme.muted, fontSize: 13 }}>{words.noSample}</Text>}
        </View>;
      })}
    </View> : null)}
  </ScrollView>;
}
