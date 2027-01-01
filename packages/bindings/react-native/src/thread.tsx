import { memo, useContext, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppState, FlatList, Pressable, Text, TextInput, View, type ListRenderItem } from "react-native";
import type { Card, CardAction, CardRefHost, ContentPart, FeedbackDetail, Message, RunState } from "@supersolutions/super-harness-core";
import { useAgentClient, useAgentState, useBranches, useCardAction } from "@supersolutions/super-chat-react";
import { memoryNotesOf, zhTW, type Labels, type LabelsOverride, type MarkdownOptions } from "@supersolutions/super-chat-ui-core";
import { CardHost } from "./card.js";
import { FeedbackForm, type NativeFeedbackForm } from "./feedback.js";
import { QuoteContext, QuotePicker, sentencesOf, type QuoteActions } from "./quote.js";
import { nativeLabels } from "./labels.js";
import { Markdown, MarkdownActions } from "./markdown.js";
import { CardPanelContext, PanelLine } from "./panel.js";
import { CardRefSheet, CardRefTargets, useCardRefs } from "./refs.js";
import { SurfaceProvider, type SurfaceOptions } from "./surface.js";
import { Thinking } from "./widgets.js";
import { PendingPlaceholder, StreamCursor } from "./native-stream-feedback.js";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";
import { savedCards, turnFlow, type FlowItem, type ToolResult, type ToolStatus } from "./turn-flow.js";
import { subscribeToRecovery, type ThreadRecovery } from "./turn-recovery.js";

export type NativeSuggestion = string | { label: string; prompt: string };

export type ThreadProps = {
  theme?: ChatTheme;
  locale?: string;
  renderText?: (text: string) => ReactNode;
  renderAttachment?: (part: Extract<ContentPart, { type: "image" | "file" | "audio" }>) => ReactNode;
  renderMessageActions?: (message: Message) => ReactNode;
  renderToolOutput?: (result: ToolResult) => ReactNode;
  recovery?: ThreadRecovery;
  empty?: ReactNode;
  /** What the empty conversation shows when `empty` is not given. A suggestion is sent when pressed. */
  welcome?: { title?: string; text?: string; suggestions?: readonly NativeSuggestion[] };
  /** Put words on the clipboard. Given, answers and code blocks get a Copy button. */
  onCopy?: (text: string) => void;
  /** Shows thumbs under answers and reports each press. A rejected promise takes the thumb back. */
  onFeedback?: (message: Message, value: "up" | "down" | null, detail?: FeedbackDetail) => void | Promise<void>;
  /** The bad thumb opens this form instead of reporting at once. */
  feedbackForm?: NativeFeedbackForm;
  /**
   * A `ref:` link in an answer was pressed. Left out, the thread opens the card it names, with the cited source
   * marked, or hands the press to a card that answers references itself.
   */
  onRef?: (href: string) => void;
  /** Given, each message gets "Add to chat", which hands over its words, for example to quote them in the composer. */
  onQuote?: (text: string, message: Message) => void;
  /** Given, each message gets "Ask in side chat". Pass the words to `SideChat`'s `quote`. */
  onAskAside?: (text: string, message: Message) => void;
  /** A "Remembered" or "Forgot" note was pressed, for example to open `MemoryPanel` on that fact. */
  onOpenMemory?: (key: string) => void;
  /** Built-in actions to leave out. All are on. */
  actions?: { edit?: boolean; regenerate?: boolean; branches?: boolean };
  markdown?: MarkdownOptions;
  /** Your surface components and where surfaces are drawn. */
  surfaces?: SurfaceOptions;
  /** The strings of the parts below, over the ones `locale` picks. */
  strings?: LabelsOverride;
  labels?: {
    working?: string;
    failed?: string;
    retry?: string;
    attachment?: string;
    toolStatus?: Partial<Record<ToolStatus, string>>;
    /** The button that lists a message's sentences to quote some of them. */
    pickSentences?: string;
  };
};

const Prose = memo(function Prose({ text, theme, renderText, streaming }: {
  text: string;
  theme: ChatTheme;
  renderText?: ThreadProps["renderText"];
  streaming: boolean;
}) {
  return <>
    {renderText ? renderText(text) : <Markdown text={text} theme={theme} streaming={streaming} />}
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
    {cards.map(card => <ThreadCard key={card.id} card={card} theme={theme} locale={locale} onRespond={pendingId === card.id ? respond : undefined} />)}
    {result && renderToolOutput ? renderToolOutput(result) : null}
  </View>;
}, (a, b) => a.theme === b.theme && a.locale === b.locale && a.renderToolOutput === b.renderToolOutput && a.labels === b.labels &&
  a.pendingId === b.pendingId && a.respond === b.respond && a.item.name === b.item.name &&
  a.item.status === b.item.status && a.item.preview === b.item.preview && a.item.result === b.item.result && a.item.loading === b.item.loading &&
  a.item.cards.length === b.item.cards.length && a.item.cards.every((card, index) => card === b.item.cards[index]));

/** A panel card leaves a line here when the screen has a `CardPanel`; otherwise it is drawn in place. */
function RefCard({ card, theme, locale, onRespond }: { card: Card; theme: ChatTheme; locale?: string; onRespond?: Respond }) {
  const register = useContext(CardRefTargets);
  // Stable per card: a renderer reports its handle from an effect, which a new function each render would re-run.
  const registerRef = useCallback((handle: CardRefHost | null) => register?.(card.id, handle), [register, card.id]);
  return <CardHost card={card} theme={theme} locale={locale} onRespond={onRespond} registerRef={registerRef} />;
}

function ThreadCard({ card, theme, locale, onRespond }: { card: Card; theme: ChatTheme; locale?: string; onRespond?: Respond }) {
  const panel = useContext(CardPanelContext);
  if (panel && card.placement === "panel" && !card.expired) return <PanelLine card={card} theme={theme} />;
  return <RefCard card={card} theme={theme} locale={locale} onRespond={onRespond} />;
}

function TurnContent({ items, theme, locale, renderText, renderToolOutput, labels, pendingId, respond, streaming = false }: RenderTurnProps & {
  items: readonly FlowItem[];
  pendingId?: string;
  respond?: Respond;
  streaming?: boolean;
}) {
  return items.map((item, index) => {
    if (item.type === "text") return <Prose key={item.key} text={item.text} theme={theme} renderText={renderText}
      streaming={streaming && index === items.length - 1} />;
    if (item.type === "card") return <ThreadCard key={item.key} card={item.card} theme={theme} locale={locale}
      onRespond={pendingId === item.card.id ? respond : undefined} />;
    return <ToolOutput key={item.key} item={item} theme={theme} locale={locale} renderToolOutput={renderToolOutput} labels={labels}
      pendingId={pendingId} respond={respond} />;
  });
}

type RowOptions = Pick<ThreadProps, "onCopy" | "onFeedback" | "feedbackForm" | "onQuote" | "onAskAside" | "onOpenMemory" | "actions" | "locale"> & { words: Labels; pickLabel: string };

const textOfParts = (parts: readonly ContentPart[], type: "text" | "reasoning") =>
  parts.filter((part) => part.type === type).map((part) => (part as { text: string }).text).join("\n\n");

function Action({ label, onPress, theme, disabled, selected }: { label: string; onPress: () => void; theme: ChatTheme; disabled?: boolean; selected?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress} hitSlop={10}
    style={{ paddingVertical: 4, paddingHorizontal: 6, opacity: disabled ? 0.5 : 1 }}>
    <Text style={{ color: selected ? theme.accent : theme.muted, fontSize: 13, fontWeight: selected ? "700" : "400" }}>{label}</Text>
  </Pressable>;
}

function MemoryNotes({ parts, theme, words, onOpenMemory }: { parts: readonly ContentPart[]; theme: ChatTheme; words: Labels; onOpenMemory?: (key: string) => void }) {
  const notes = memoryNotesOf(parts);
  const first = (type: "remembered" | "forgot") => notes.find((note) => note.type === type);
  return <>
    {(["remembered", "forgot"] as const).map((type) => {
      const note = first(type);
      return note ? <Text key={type} accessibilityRole={onOpenMemory ? "button" : "text"} style={{ color: theme.muted, fontSize: 13 }}
        onPress={onOpenMemory ? () => onOpenMemory(note.key) : undefined}>
        {type === "remembered" ? words.memoryRemembered : words.memoryForgot}
      </Text> : null;
    })}
  </>;
}

function Actions({ message, theme, options, last, onEdit, onPick }: { message: Message; theme: ChatTheme; options: RowOptions; last: boolean; onEdit?: () => void; onPick?: () => void }) {
  const client = useAgentClient();
  const busy = useAgentState((state) => state.status === "running" || state.status === "awaiting-user");
  const branches = useBranches(message.id);
  const [verdict, setVerdict] = useState<"up" | "down" | null>(null);
  const [detail, setDetail] = useState<FeedbackDetail>();
  const [asking, setAsking] = useState(false);
  const { words, actions, onCopy, onFeedback, feedbackForm, onQuote, onAskAside } = options;
  const answer = message.role === "assistant";
  const source = textOfParts(message.parts, "text");
  const judge = (value: "up" | "down") => {
    if (value === "down" && feedbackForm) return setAsking((was) => !was);
    setAsking(false);
    const next = verdict === value ? null : value;
    const before = verdict;
    setVerdict(next);
    void (async () => onFeedback!(message, next))().catch(() => setVerdict(before));
  };
  const items = [
    answer && onCopy && source ? <Action key="copy" theme={theme} label={words.copy} onPress={() => onCopy(source)} /> : null,
    answer && last && actions?.regenerate !== false ? <Action key="again" theme={theme} label={words.retry} disabled={busy}
      onPress={() => void client.regenerate().catch(() => {})} /> : null,
    answer && onFeedback && source ? <Action key="up" theme={theme} label={`👍 ${words.feedbackGood}`} selected={verdict === "up"} onPress={() => judge("up")} /> : null,
    answer && onFeedback && source ? <Action key="down" theme={theme} label={`👎 ${words.feedbackBad}`} selected={verdict === "down"} onPress={() => judge("down")} /> : null,
    onEdit && source ? <Action key="edit" theme={theme} label={words.editMessage} disabled={busy} onPress={onEdit} /> : null,
    onQuote && source ? <Action key="quote" theme={theme} label={words.addToChat} onPress={() => onQuote(source, message)} /> : null,
    onAskAside && source ? <Action key="aside" theme={theme} label={words.askInSideChat} onPress={() => onAskAside(source, message)} /> : null,
    onPick && (onQuote || onAskAside) && sentencesOf(source).length > 1 ? <Action key="pick" theme={theme} label={options.pickLabel} onPress={onPick} /> : null,
    branches.count > 1 && actions?.branches !== false ? <View key="branches" style={{ flexDirection: "row", alignItems: "center" }}>
      <Action theme={theme} label="‹" disabled={busy || branches.index <= 0} onPress={branches.prev} />
      <Text style={{ color: theme.muted, fontSize: 13 }}>{branches.index + 1}/{branches.count}</Text>
      <Action theme={theme} label="›" disabled={busy || branches.index >= branches.count - 1} onPress={branches.next} />
    </View> : null,
  ].filter(Boolean);
  if (!items.length) return null;
  return <View style={{ gap: 6 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>{items}</View>
    {asking && feedbackForm && onFeedback ? <FeedbackForm config={feedbackForm} initial={detail ?? feedbackForm.initial?.(message)} theme={theme} locale={options.locale}
      onSubmit={async (next) => {
        await onFeedback(message, "down", next);
        setVerdict("down");
        setDetail(next);
        setAsking(false);
      }}
      onCancel={() => setAsking(false)}
      onTakeBack={verdict === "down" ? async () => {
        await onFeedback(message, null);
        setVerdict(null);
        setDetail(undefined);
        setAsking(false);
      } : undefined} /> : null}
  </View>;
}

const Row = memo(function Row({ message, theme, locale, renderText, renderAttachment, renderMessageActions, renderToolOutput, labels, options, last }: ThreadProps & {
  message: Message;
  theme: ChatTheme;
  options: RowOptions;
  last: boolean;
}) {
  const client = useAgentClient();
  const [draft, setDraft] = useState<string>();
  const reasoning = message.role === "assistant" ? textOfParts(message.parts, "reasoning") : "";
  const editable = message.role === "user" && options.actions?.edit !== false;
  const [picking, setPicking] = useState<string>();
  const { onQuote, onAskAside, words, pickLabel } = options;
  // The message's own words and its document cards are picked from the same sheet.
  const quoting = useMemo<QuoteActions | undefined>(() => onQuote || onAskAside ? {
    ...(onQuote ? { quote: (text: string) => onQuote(text, message) } : {}),
    ...(onAskAside ? { aside: (text: string) => onAskAside(text, message) } : {}),
    words: { pick: pickLabel, addToChat: words.addToChat, askInSideChat: words.askInSideChat, cancel: words.cancel },
  } : undefined, [onQuote, onAskAside, message, words, pickLabel]);
  const save = () => {
    const words = draft?.trim();
    if (!words || client.isRunning) return;
    setDraft(undefined);
    const kept = message.parts.filter((part) => part.type !== "text");
    void client.editMessage(message.id, kept.length ? [...kept, { type: "text", text: words }] : words).catch(() => {});
  };
  return <QuoteContext.Provider value={quoting}><View style={{
    alignSelf: message.role === "user" ? "flex-end" : "stretch",
    maxWidth: message.role === "user" ? "88%" : "100%",
    backgroundColor: message.role === "user" ? theme.userMessage : theme.surface,
    borderRadius: 14, padding: 12, gap: 8,
  }}>
    {reasoning ? <Thinking text={reasoning} theme={theme} labels={options.words} /> : null}
    {draft === undefined ? <TurnContent items={turnFlow(message.parts, savedCards(message.parts))}
      theme={theme} locale={locale} renderText={message.role === "user" ? (text) => <Text selectable style={{ color: theme.text, fontSize: 16, lineHeight: 23 }}>{text}</Text> : renderText}
      renderToolOutput={renderToolOutput} labels={labels} /> : <View style={{ gap: 6, minWidth: 220 }}>
      <TextInput multiline autoFocus value={draft} onChangeText={setDraft} accessibilityLabel={options.words.editMessage}
        style={{ color: theme.text, fontSize: 16, borderWidth: 1, borderColor: theme.border, borderRadius: 8, padding: 8 }} />
      <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
        <Action theme={theme} label={options.words.cancel} onPress={() => setDraft(undefined)} />
        <Action theme={theme} label={options.words.sendEdited} selected disabled={!draft.trim()} onPress={save} />
      </View>
    </View>}
    {message.parts.map((part, index) => {
      if (part.type !== "file" && part.type !== "image" && part.type !== "audio") return null;
      const fallback = part.type === "file" ? part.filename : part.type === "audio" ? part.transcript : undefined;
      return <View key={index}>
        {renderAttachment ? renderAttachment(part) : <Text style={{ color: theme.muted }}>{fallback ?? labels?.attachment ?? "Attachment"}</Text>}
      </View>;
    })}
    <MemoryNotes parts={message.parts} theme={theme} words={options.words} onOpenMemory={options.onOpenMemory} />
    {draft === undefined ? <Actions message={message} theme={theme} options={options} last={last}
      onEdit={editable ? () => setDraft(textOfParts(message.parts, "text")) : undefined}
      onPick={() => setPicking(textOfParts(message.parts, "text"))} /> : null}
    {renderMessageActions?.(message)}
    {picking !== undefined && quoting ? <QuotePicker text={picking} actions={quoting} theme={theme} onClose={() => setPicking(undefined)} /> : null}
  </View></QuoteContext.Provider>;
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

function LiveTurn(props: RenderTurnProps & { words: Labels }) {
  const run = useLiveRun();
  const { pending, respond } = useCardAction();
  return run ? <LiveContent {...props} run={run} pendingId={pending?.id} respond={respond} /> : null;
}

function LiveContent({ run, theme, locale, renderText, renderToolOutput, labels, pendingId, respond, words }: RenderTurnProps & {
  words: Labels;
  run: RunState;
  pendingId?: string;
  respond: Respond;
}) {
  const items = useMemo(() => turnFlow(run.parts, run.cards, run), [run]);
  const announced = useRef(false);
  const reasoning = textOfParts(run.parts, "reasoning");
  const thought = reasoning ? <Thinking text={reasoning} streaming={!items.some((item) => item.type === "text")} theme={theme} labels={words} /> : null;
  if (items.length === 0) {
    return run.status === "awaiting-user" ? null : thought ? <View style={{ padding: 12 }}>{thought}</View> :
      <PendingPlaceholder theme={theme} label={labels?.working ?? "Working…"} announced={announced} padded />;
  }
  return <View style={{ gap: 8, padding: 12 }} accessibilityState={{ busy: run.status !== "awaiting-user" }}>
    {thought}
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

function Welcome({ welcome, theme }: { welcome: NonNullable<ThreadProps["welcome"]>; theme: ChatTheme }) {
  const client = useAgentClient();
  const layout = useChatLayout();
  return <View style={{ gap: 8, paddingVertical: 24, alignItems: "center" }}>
    {welcome.title ? <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 20, fontWeight: "700", textAlign: "center" }}>{welcome.title}</Text> : null}
    {welcome.text ? <Text style={{ color: theme.muted, textAlign: "center" }}>{welcome.text}</Text> : null}
    {welcome.suggestions?.map((item, index) => {
      const { label, prompt } = typeof item === "string" ? { label: item, prompt: item } : item;
      return <Pressable key={index} accessibilityRole="button" onPress={() => void client.send(prompt).catch(() => {})}
        style={{ minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: theme.border }}>
        <Text style={{ color: theme.text }}>{label}</Text>
      </Pressable>;
    })}
  </View>;
}

const messageKey = (message: Message) => message.id;
const keepVisible = { minIndexForVisible: 0, autoscrollToTopThreshold: 100 };

/** The committed list subscribes only to messages. The live turn subscribes to streamed output. */
export function Thread({ theme, locale, renderText, renderAttachment, renderMessageActions, renderToolOutput, recovery, labels, empty, welcome, onCopy, onFeedback, feedbackForm, onRef, onQuote, onAskAside, onOpenMemory, actions, markdown, surfaces, strings }: ThreadProps) {
  const client = useAgentClient();
  const temporary = useAgentState(state => Boolean(state.temporary));
  const words = useMemo(() => nativeLabels(locale, strings), [locale, strings]);
  const pickLabel = labels?.pickSentences ?? (words.addToChat === zhTW.addToChat ? "選句子" : "Pick sentences");
  const options = useMemo(() => ({ words, locale, onCopy, onFeedback, feedbackForm, onQuote, onAskAside, onOpenMemory, actions, pickLabel }),
    [words, locale, onCopy, onFeedback, feedbackForm, onQuote, onAskAside, onOpenMemory, actions, pickLabel]);
  const refs = useCardRefs(onRef);
  const around = useMemo(() => ({ onCopy, onRef: refs.press, options: markdown, labels: words }), [onCopy, refs.press, markdown, words]);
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
  const renderItem = useCallback<ListRenderItem<Message>>(({ item, index }) => <Row message={item} theme={colors} locale={locale}
    renderText={renderText} renderAttachment={renderAttachment} renderMessageActions={renderMessageActions}
    renderToolOutput={renderToolOutput} labels={labels} options={options} last={index === 0} />,
  [colors, locale, renderText, renderAttachment, renderMessageActions, renderToolOutput, labels, options]);
  const blank = empty ?? (welcome ? <Welcome welcome={welcome} theme={colors} /> : undefined);
  const list = <FlatList
    key={threadId}
    inverted
    maintainVisibleContentPosition={keepVisible}
    style={{ flex: 1, backgroundColor: colors.surface }}
    data={visible}
    renderItem={renderItem}
    keyExtractor={messageKey}
    keyboardShouldPersistTaps="handled"
    contentContainerStyle={{
      // No window yet (a page rendered on a server) reads as 0 wide, which must not become the limit.
      width: "100%", maxWidth: layout.contentMaxWidth || undefined, alignSelf: "center",
      padding: layout.gutter, gap: layout.messageGap,
    }}
    ListEmptyComponent={blank ? <View>{blank}</View> : undefined}
    ListHeaderComponent={<>
      <LiveTurn theme={colors} locale={locale} renderText={renderText} renderToolOutput={renderToolOutput} labels={labels} words={words} />
      <Failure theme={colors} labels={labels} onRetry={retry} />
    </>}
    ListFooterComponent={temporary ? <Text style={{ color: colors.muted, fontSize: 13, textAlign: "center" }}>{words.temporaryChatNote(Boolean(client.getConfig().temporaryChat?.persist))}</Text> : undefined}
  />;
  const body = <CardRefTargets.Provider value={refs.register}>
    {list}
    <CardRefSheet shown={refs.shown} onClose={refs.close} theme={colors} locale={locale} words={words} />
  </CardRefTargets.Provider>;
  return <MarkdownActions.Provider value={around}>
    {surfaces ? <SurfaceProvider {...surfaces}>{body}</SurfaceProvider> : body}
  </MarkdownActions.Provider>;
}
