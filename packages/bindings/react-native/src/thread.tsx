import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppState, FlatList, Pressable, Text, View, type ListRenderItem } from "react-native";
import type { CardAction, ContentPart, Message, RunState } from "@supersolutions/super-chat-core";
import { useAgentClient, useAgentState, useCardAction } from "@supersolutions/super-chat-react";
import { CardHost } from "./card.js";
import { PendingPlaceholder, StreamCursor } from "./native-stream-feedback.js";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";
import { savedCards, turnFlow, type FlowItem, type ToolResult, type ToolStatus } from "./turn-flow.js";
import { subscribeToRecovery, type ThreadRecovery } from "./turn-recovery.js";

export type ThreadProps = {
  theme?: ChatTheme;
  locale?: string;
  renderText?: (text: string) => ReactNode;
  renderAttachment?: (part: Extract<ContentPart, { type: "image" | "file" | "audio" }>) => ReactNode;
  renderMessageActions?: (message: Message) => ReactNode;
  renderToolOutput?: (result: ToolResult) => ReactNode;
  recovery?: ThreadRecovery;
  empty?: ReactNode;
  labels?: {
    working?: string;
    failed?: string;
    retry?: string;
    attachment?: string;
    toolStatus?: Partial<Record<ToolStatus, string>>;
  };
};

const Prose = memo(function Prose({ text, theme, renderText, streaming }: {
  text: string;
  theme: ChatTheme;
  renderText?: ThreadProps["renderText"];
  streaming: boolean;
}) {
  return <>
    {renderText ? renderText(text) : <Text selectable style={{ color: theme.text, fontSize: 16, lineHeight: 23 }}>{text}</Text>}
    {streaming && text ? <StreamCursor text={text} color={theme.accent} /> : null}
  </>;
});

const toolLabels: Record<ToolStatus, string> = {
  pending: "Preparing",
  running: "Running",
  "awaiting-approval": "Waiting for response",
  done: "Completed",
  error: "Failed",
  denied: "Declined",
  interrupted: "Interrupted",
};

type Respond = (action: Omit<CardAction, "at">) => void;
type RenderTurnProps = {
  theme: ChatTheme;
  locale?: string;
  renderText?: ThreadProps["renderText"];
  renderToolOutput?: ThreadProps["renderToolOutput"];
  labels?: ThreadProps["labels"];
};

const ToolOutput = memo(function ToolOutput({ item, theme, locale, renderToolOutput, labels, pendingId, respond }: Omit<RenderTurnProps, "renderText"> & {
  item: Extract<FlowItem, { type: "output" }>;
  pendingId?: string;
  respond?: Respond;
}) {
  const { name, status, callId, cards, preview, result, loading } = item;
  const color = status === "error" ? theme.danger : theme.muted;
  const pending = (status === "pending" || status === "running") && !preview && !cards.length;
  const announced = useRef(false);
  return <View style={{ gap: 8 }}>
    <Text style={{ color, fontSize: 14 }}>{name} · {labels?.toolStatus?.[status] ?? toolLabels[status]}</Text>
    {pending ? <PendingPlaceholder theme={theme} hint={loading} label={labels?.working} announced={announced} /> : null}
    {preview ? <CardHost card={{ id: callId, callId, spec: preview }} theme={theme} locale={locale} partial /> : null}
    {cards.map(card => <CardHost key={card.id} card={card} theme={theme} locale={locale} onRespond={pendingId === card.id ? respond : undefined} />)}
    {result && renderToolOutput ? renderToolOutput(result) : null}
  </View>;
}, (a, b) => a.theme === b.theme && a.locale === b.locale && a.renderToolOutput === b.renderToolOutput && a.labels === b.labels &&
  a.pendingId === b.pendingId && a.respond === b.respond && a.item.name === b.item.name &&
  a.item.status === b.item.status && a.item.preview === b.item.preview && a.item.result === b.item.result && a.item.loading === b.item.loading &&
  a.item.cards.length === b.item.cards.length && a.item.cards.every((card, index) => card === b.item.cards[index]));

function TurnContent({ items, theme, locale, renderText, renderToolOutput, labels, pendingId, respond, streaming = false }: RenderTurnProps & {
  items: readonly FlowItem[];
  pendingId?: string;
  respond?: Respond;
  streaming?: boolean;
}) {
  return items.map((item, index) => {
    if (item.type === "text") return <Prose key={item.key} text={item.text} theme={theme} renderText={renderText}
      streaming={streaming && index === items.length - 1} />;
    if (item.type === "card") return <CardHost key={item.key} card={item.card} theme={theme} locale={locale}
      onRespond={pendingId === item.card.id ? respond : undefined} />;
    return <ToolOutput key={item.key} item={item} theme={theme} locale={locale} renderToolOutput={renderToolOutput} labels={labels}
      pendingId={pendingId} respond={respond} />;
  });
}

const Row = memo(function Row({ message, theme, locale, renderText, renderAttachment, renderMessageActions, renderToolOutput, labels }: ThreadProps & {
  message: Message;
  theme: ChatTheme;
}) {
  return <View style={{
    alignSelf: message.role === "user" ? "flex-end" : "stretch",
    maxWidth: message.role === "user" ? "88%" : "100%",
    backgroundColor: message.role === "user" ? theme.userMessage : theme.surface,
    borderRadius: 14, padding: 12, gap: 8,
  }}>
    <TurnContent items={turnFlow(message.parts, savedCards(message.parts))}
      theme={theme} locale={locale} renderText={renderText} renderToolOutput={renderToolOutput} labels={labels} />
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

function useLiveRun(): RunState | null {
  const client = useAgentClient();
  const snapshot = useCallback(() => {
    const state = client.store.get();
    return state.status === "running" || state.status === "awaiting-user" ? state.run : null;
  }, [client]);
  const subscribe = useCallback((notify: () => void) => {
    let frame: number | undefined;
    let latest = snapshot();
    const unsubscribe = client.store.subscribe(() => {
      const next = snapshot();
      if (latest === next) return;
      const transition = latest?.runId !== next?.runId || latest?.status !== next?.status ||
        latest?.pendingCard !== next?.pendingCard;
      latest = next;
      if (transition) {
        if (frame !== undefined) cancelAnimationFrame(frame);
        frame = undefined;
        notify();
      } else if (frame === undefined) {
        frame = requestAnimationFrame(() => {
          frame = undefined;
          notify();
        });
      }
    });
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      unsubscribe();
    };
  }, [client, snapshot]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

function LiveTurn(props: RenderTurnProps) {
  const run = useLiveRun();
  const { pending, respond } = useCardAction();
  return run ? <LiveContent {...props} run={run} pendingId={pending?.id} respond={respond} /> : null;
}

function LiveContent({ run, theme, locale, renderText, renderToolOutput, labels, pendingId, respond }: RenderTurnProps & {
  run: RunState;
  pendingId?: string;
  respond: Respond;
}) {
  const items = useMemo(() => turnFlow(run.parts, run.cards, run), [run]);
  const announced = useRef(false);
  if (items.length === 0) {
    return run.status === "awaiting-user" ? null :
      <PendingPlaceholder theme={theme} label={labels?.working ?? "Working…"} announced={announced} padded />;
  }
  return <View style={{ gap: 8, padding: 12 }} accessibilityState={{ busy: run.status !== "awaiting-user" }}>
    <TurnContent items={items} theme={theme} locale={locale} renderText={renderText} renderToolOutput={renderToolOutput}
      labels={labels} pendingId={pendingId} respond={respond} streaming={run.status === "running"} />
  </View>;
}

function Failure({ theme, labels, onRetry }: {
  theme: ChatTheme;
  labels?: ThreadProps["labels"];
  onRetry: () => Promise<void>;
}) {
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
      await onRetry();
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
const keepVisible = { minIndexForVisible: 0, autoscrollToTopThreshold: 100 };

/** The committed list subscribes only to messages. The live turn subscribes to streamed output. */
export function Thread({ theme, locale, renderText, renderAttachment, renderMessageActions, renderToolOutput, recovery, labels, empty }: ThreadProps) {
  const client = useAgentClient();
  const colors = useChatTheme(theme);
  const layout = useChatLayout();
  const threadId = useAgentState(state => state.id);
  const messages = useAgentState(state => state.messages);
  const visible = useMemo(() => messages.filter(message => message.role === "user" || message.role === "assistant").reverse(), [messages]);
  const recoveryRef = useRef<ReturnType<typeof subscribeToRecovery>>(null);
  useEffect(() => {
    if (!recovery) return;
    const session = subscribeToRecovery(client, recovery);
    recoveryRef.current = session;
    let appState = AppState.currentState;
    const foreground = AppState.addEventListener("change", state => {
      const resumed = state === "active" && (appState === "background" || appState === "inactive");
      appState = state;
      if (resumed) session.available();
    });
    return () => {
      recoveryRef.current = null;
      foreground.remove();
      session.dispose();
    };
  }, [client, recovery, threadId]);
  const retry = async () => {
    if (client.store.get().id !== threadId) return;
    if (recovery) await recoveryRef.current?.retry();
    else await client.regenerate();
  };
  const renderItem = useCallback<ListRenderItem<Message>>(({ item }) => <Row message={item} theme={colors} locale={locale}
    renderText={renderText} renderAttachment={renderAttachment} renderMessageActions={renderMessageActions}
    renderToolOutput={renderToolOutput} labels={labels} />,
  [colors, locale, renderText, renderAttachment, renderMessageActions, renderToolOutput, labels]);
  return <FlatList
    key={threadId}
    inverted
    maintainVisibleContentPosition={keepVisible}
    style={{ flex: 1, backgroundColor: colors.surface }}
    data={visible}
    renderItem={renderItem}
    keyExtractor={messageKey}
    keyboardShouldPersistTaps="handled"
    contentContainerStyle={{
      width: "100%", maxWidth: layout.contentMaxWidth, alignSelf: "center",
      padding: layout.gutter, gap: layout.messageGap,
    }}
    ListEmptyComponent={empty ? <View>{empty}</View> : undefined}
    ListHeaderComponent={<>
      <LiveTurn theme={colors} locale={locale} renderText={renderText} renderToolOutput={renderToolOutput} labels={labels} />
      <Failure theme={colors} labels={labels} onRetry={retry} />
    </>}
  />;
}
