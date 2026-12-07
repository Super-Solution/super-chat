import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FlatList, Pressable, Text, View, type ListRenderItem } from "react-native";
import { layoutTurn, type Card, type CardAction, type ContentPart, type Message } from "@supersolutions/super-chat-core";
import { useAgentClient, useAgentState, useCardAction, usePartialTools, useRun, useStreamingText } from "@supersolutions/super-chat-react";
import { SUPERCHAT_MOBILE_AGENT_LOADING } from "@supersolutions/super-chat-ui/mobile-agent";
import { CardHost } from "./card.js";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";

export type ThreadProps = {
  theme?: ChatTheme;
  renderText?: (text: string) => ReactNode;
  renderAttachment?: (part: Extract<ContentPart, { type: "image" | "file" | "audio" }>) => ReactNode;
  renderMessageActions?: (message: Message) => ReactNode;
  empty?: ReactNode;
  labels?: { working?: string; failed?: string; retry?: string; attachment?: string };
};

function Prose({ text, theme, renderText }: { text: string; theme: ChatTheme; renderText?: ThreadProps["renderText"] }) {
  return renderText ? <>{renderText(text)}</> : <Text selectable style={{ color: theme.text, fontSize: 16, lineHeight: 23 }}>{text}</Text>;
}

function artifactCard(part: Extract<ContentPart, { type: "artifact" }>): Card {
  const { id, callId, action, placement } = part;
  const data = part.data;
  const validShape = typeof data === "object" && data !== null && "kind" in data && data.kind === part.kind.slice(5);
  return {
    id, callId, placement, action: action as CardAction | undefined,
    expired: validShape && "expired" in data && data.expired === true,
    spec: validShape ? data as Card["spec"] : { kind: "", title: part.title },
  };
}

const Row = memo(function Row({ message, theme, renderText, renderAttachment, renderMessageActions, labels }: ThreadProps & {
  message: Message;
  theme: ChatTheme;
}) {
  const cards = message.parts.flatMap(part => part.type === "artifact" && part.kind.startsWith("card:") ? [artifactCard(part)] : []);
  return <View style={{
    alignSelf: message.role === "user" ? "flex-end" : "stretch",
    maxWidth: message.role === "user" ? "88%" : "100%",
    backgroundColor: message.role === "user" ? theme.userMessage : theme.surface,
    borderRadius: 14, padding: 12, gap: 8,
  }}>
    {layoutTurn(message.parts, cards).map(segment => {
      if (segment.type === "text") return <Prose key={segment.key} text={segment.text} theme={theme} renderText={renderText} />;
      const items = segment.type === "card" ? [segment.card] : segment.cards;
      return <View key={segment.key} style={{ gap: 8 }}>
        {items.map(card => <CardHost key={card.id} card={card} theme={theme} />)}
      </View>;
    })}
    {message.parts.map((part, index) => {
      if (part.type !== "file" && part.type !== "image" && part.type !== "audio") return null;
      const fallback = part.type === "file" ? part.filename : part.type === "audio" ? part.transcript : undefined;
      return <View key={index}>
        {renderAttachment ? renderAttachment(part) : <Text style={{ color: theme.muted }}>{fallback ?? labels?.attachment ?? "Attachment"}</Text>}
      </View>;
    })}
    {renderMessageActions?.(message)}
  </View>;
});

function LiveTurn({ theme, renderText, labels }: ThreadProps & { theme: ChatTheme }) {
  const status = useRun(run => run.status);
  const cards = useRun(run => run.cards);
  const partial = usePartialTools();
  const text = useStreamingText();
  const { pending, respond } = useCardAction();
  const active = status === "running" || status === "awaiting-user";
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setDelayed(true), SUPERCHAT_MOBILE_AGENT_LOADING.skeletonDelayMs);
    return () => { clearTimeout(timer); setDelayed(false); };
  }, [active]);
  if (!active) return null;

  const live = new Map<string, { card: Card; partial?: boolean }>();
  for (const part of Object.values(partial)) {
    if (part.partialCard) live.set(part.callId, {
      card: { id: part.callId, callId: part.callId, spec: part.partialCard }, partial: true,
    });
  }
  const settled = pending && !cards.some(card => card.id === pending.id) ? [...cards, pending] : cards;
  const perCall = new Map<string, number>();
  for (const { callId } of settled) {
    if (callId) perCall.set(callId, (perCall.get(callId) ?? 0) + 1);
  }
  for (const card of settled) {
    if (card.callId) live.delete(card.callId);
    const key = card.callId && perCall.get(card.callId) === 1 ? card.callId : card.id;
    live.set(key, { card });
  }
  const working = delayed && !text && live.size === 0;
  return <View style={{ gap: 8, padding: 12 }} accessibilityState={{ busy: status === "running" }}>
    {working ? <Text style={{ color: theme.muted }} accessibilityLiveRegion="polite">{labels?.working ?? "Working…"}</Text> : null}
    {text ? <Prose text={text} theme={theme} renderText={renderText} /> : null}
    {[...live].map(([key, entry]) => <CardHost key={key} {...entry} theme={theme}
      onRespond={pending?.id === entry.card.id ? respond : undefined} />)}
  </View>;
}

function Failure({ theme, labels }: ThreadProps & { theme: ChatTheme }) {
  const client = useAgentClient();
  const status = useAgentState(state => state.status);
  const error = useAgentState(state => state.error);
  const [retrying, setRetrying] = useState(false);
  const pending = useRef(false);
  const layout = useChatLayout();
  if (status !== "error" && !error) return null;
  const retry = async () => {
    if (pending.current) return;
    pending.current = true;
    setRetrying(true);
    try {
      await client.regenerate();
    } catch {
      // The existing failure stays actionable if retry fails before a new run starts.
    } finally {
      pending.current = false;
      setRetrying(false);
    }
  };
  return <View style={{ gap: 4, padding: 12 }}>
    <Text accessibilityRole="alert" style={{ color: theme.danger }}>{labels?.failed ?? "The reply could not finish."}</Text>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: retrying, busy: retrying }} disabled={retrying}
      onPress={() => void retry()} style={{ minHeight: layout.touchTarget, alignSelf: "flex-start", justifyContent: "center" }}>
      <Text style={{ color: theme.accent, fontWeight: "600" }}>{labels?.retry ?? "Retry"}</Text>
    </Pressable>
  </View>;
}

const messageKey = (message: Message) => message.id;

/** The committed list subscribes only to messages. The live footer subscribes to streamed output. */
export function Thread({ theme, renderText, renderAttachment, renderMessageActions, labels, empty }: ThreadProps) {
  const colors = useChatTheme(theme);
  const layout = useChatLayout();
  const messages = useAgentState(state => state.messages);
  const visible = useMemo(() => messages.filter(message => message.role === "user" || message.role === "assistant"), [messages]);
  const list = useRef<FlatList<Message>>(null);
  const follow = useRef(true);
  const renderItem = useCallback<ListRenderItem<Message>>(({ item }) => <Row message={item} theme={colors}
    renderText={renderText} renderAttachment={renderAttachment} renderMessageActions={renderMessageActions} labels={labels} />,
  [colors, renderText, renderAttachment, renderMessageActions, labels]);
  return <FlatList
    ref={list}
    style={{ flex: 1, backgroundColor: colors.surface }}
    data={visible}
    renderItem={renderItem}
    keyExtractor={messageKey}
    keyboardShouldPersistTaps="handled"
    contentContainerStyle={{
      width: "100%", maxWidth: layout.contentMaxWidth, alignSelf: "center",
      padding: layout.gutter, gap: layout.messageGap,
    }}
    onScroll={({ nativeEvent }) => {
      follow.current = nativeEvent.contentSize.height - nativeEvent.layoutMeasurement.height - nativeEvent.contentOffset.y < 100;
    }}
    scrollEventThrottle={32}
    onContentSizeChange={() => { if (follow.current) list.current?.scrollToEnd({ animated: false }); }}
    ListEmptyComponent={empty ? <>{empty}</> : undefined}
    ListFooterComponent={<>
      <LiveTurn theme={colors} renderText={renderText} labels={labels} />
      <Failure theme={colors} labels={labels} />
    </>}
  />;
}
