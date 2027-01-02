// What a card can do besides being read: copy and share, sorting and "show all" for tables, a draft the person can
// edit and send, sources that open, and a line diff. The web views do the same with a clipboard, downloads and links.

import { createContext, useContext, useState, type ReactNode } from "react";
import { Linking, Pressable, ScrollView, Share, Text, TextInput, View } from "react-native";
import { buildMailto, type BuiltinCard, type EmailCard } from "@supersolutions/super-harness-core";
import { citedDate, diffLines, formatDelta, formatValue, safeHref, sortRows, tableToTsv, type Labels } from "@supersolutions/super-chat-ui-core";
import { MarkdownActions } from "./markdown.js";
import { useChatLayout, type ChatTheme } from "./theme.js";
import type { NativeCardLabels } from "./native-card-labels.js";

/** The kit's words, and the few only a phone's cards need. */
export type CardWords = Labels & Pick<NativeCardLabels, "share" | "shareFailed" | "sendFailed">;

export type CardHandlers = {
  /** Puts text on the clipboard. Without it (and outside a `Thread` with `onCopy`) no Copy button is drawn. */
  onCopy?: (text: string) => void;
  /** Sends an email card. Absent means no Send button: the draft can still be opened in a mail app. */
  onSendEmail?: (email: EmailCard) => void | Promise<void>;
};

export const CardHandlersContext = createContext<CardHandlers>({});

/** The source a `[words](ref:card?cite=…)` link named, so the card can mark it. */
export const CitedSource = createContext<{ cardId: string; index: number } | undefined>(undefined);

export function CardButton({ label, theme, onPress, primary = false, disabled = false, selected }: {
  label: string;
  theme: ChatTheme;
  onPress: () => void;
  primary?: boolean;
  disabled?: boolean;
  selected?: boolean;
}) {
  const layout = useChatLayout();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    style={{ minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1,
      borderColor: primary ? theme.accent : theme.border, backgroundColor: primary ? theme.accent : "transparent", opacity: disabled ? 0.5 : 1 }}>
    <Text style={{ color: primary ? theme.onAccent : theme.accent }}>{label}</Text>
  </Pressable>;
}

const Row = ({ children }: { children: ReactNode }) => <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{children}</View>;

/** Copy and share for a card that is read, not answered. */
export function CardActions({ text, title, theme, words, children }: {
  text: () => string;
  title?: string;
  theme: ChatTheme;
  words: CardWords;
  children?: ReactNode;
}) {
  const around = useContext(MarkdownActions);
  const handlers = useContext(CardHandlersContext);
  const onCopy = handlers.onCopy ?? around.onCopy;
  const [state, setState] = useState<"idle" | "copied" | "copyFailed" | "shareFailed">("idle");
  const share = async () => {
    try {
      await Share.share({ message: text(), ...(title ? { title } : {}) });
      setState("idle");
    } catch {
      // A browser without a share sheet, for one: say so, since nothing else would happen.
      setState("shareFailed");
    }
  };
  const copy = () => {
    try {
      onCopy!(text());
      setState("copied");
    } catch {
      setState("copyFailed");
    }
  };
  return <Row>
    {children}
    {onCopy ? <CardButton theme={theme} label={state === "copied" ? words.copied : state === "copyFailed" ? words.copyFailed : words.copy} onPress={copy} /> : null}
    <CardButton theme={theme} label={state === "shareFailed" ? words.shareFailed : words.share} onPress={() => void share()} />
  </Row>;
}

/** Beyond this many rows (or lines) a card starts folded, so it does not become the whole screen. */
const FOLD_ROWS = 30;
const FOLD_LINES = 40;

export function TableView({ spec, theme, words, partial }: {
  spec: Extract<BuiltinCard, { kind: "table" }>;
  theme: ChatTheme;
  words: CardWords;
  partial: boolean;
}) {
  const [sort, setSort] = useState<{ by?: string; dir: "asc" | "desc" }>({ by: spec.sortBy, dir: spec.sortDir ?? "desc" });
  const [all, setAll] = useState(false);
  const rows = sortRows(spec.rows, sort.by, sort.dir);
  const ink = { color: theme.text, width: 132, padding: 6 };
  const tsv = () => tableToTsv(spec.columns.map((column) => column.label), rows.map((row) => spec.columns.map((column) => formatValue(row[column.key], column.format))));
  return <>
    {spec.caption ? <Text style={{ color: theme.muted }}>{spec.caption}</Text> : null}
    <ScrollView horizontal>
      <View>
        <View style={{ flexDirection: "row" }}>
          {/* A table still filling would reshuffle on every row, so sorting waits for the whole card. */}
          {spec.columns.map((column) => <Pressable key={column.key} accessibilityRole="button" accessibilityState={{ disabled: partial, selected: sort.by === column.key }}
            disabled={partial} onPress={() => setSort((now) => ({ by: column.key, dir: now.by === column.key && now.dir === "desc" ? "asc" : "desc" }))}>
            <Text style={{ ...ink, fontWeight: "700", textAlign: column.align ?? "left" }}>
              {column.label}{sort.by === column.key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
            </Text>
          </Pressable>)}
        </View>
        {(all ? rows : rows.slice(0, FOLD_ROWS)).map((row, index) => <View key={index} style={{ flexDirection: "row", borderTopWidth: 1, borderColor: theme.border }}>
          {spec.columns.map((column) => <Text selectable key={column.key} style={{ ...ink, textAlign: column.align ?? "left" }}>
            {formatValue(row[column.key], column.format)}
          </Text>)}
        </View>)}
      </View>
    </ScrollView>
    {rows.length > FOLD_ROWS ? <CardButton theme={theme} label={all ? words.showLess : words.showAll(rows.length)} onPress={() => setAll(!all)} /> : null}
    {partial ? null : <CardActions theme={theme} words={words} title={spec.title} text={tsv} />}
  </>;
}

/** Long text folded to its first lines, with a button for the rest. */
export function Folded({ text, theme, words, children }: { text: string; theme: ChatTheme; words: CardWords; children: (shown: string) => ReactNode }) {
  const [all, setAll] = useState(false);
  const lines = text.split("\n");
  const long = lines.length > FOLD_LINES;
  return <>
    {children(long && !all ? lines.slice(0, FOLD_LINES).join("\n") : text)}
    {long ? <CardButton theme={theme} label={all ? words.showLess : words.showAllLines(lines.length)} onPress={() => setAll(!all)} /> : null}
  </>;
}

export function StatItems({ spec, theme }: { spec: Extract<BuiltinCard, { kind: "stats" | "keyvalue" }>; theme: ChatTheme }) {
  return <>{spec.items.map((item, index) => {
    const delta = "delta" in item && typeof item.delta === "number" ? item.delta : undefined;
    return <View key={index} style={{ gap: 2 }}>
      <Text selectable style={{ color: theme.text }}>
        <Text style={{ color: theme.muted }}>{item.label} · </Text>
        {formatValue(item.value, item.format)}
        {delta !== undefined ? <Text style={{ color: delta < 0 ? theme.danger : theme.accent }}>
          {" "}({formatDelta(delta, ("deltaFormat" in item ? item.deltaFormat : undefined) ?? "percent")})
        </Text> : null}
      </Text>
      {"hint" in item && item.hint ? <Text style={{ color: theme.muted, fontSize: 13 }}>{item.hint}</Text> : null}
    </View>;
  })}</>;
}

export function CitationItems({ spec, cardId, theme, locale }: { spec: Extract<BuiltinCard, { kind: "citations" }>; cardId: string; theme: ChatTheme; locale?: string }) {
  const cited = useContext(CitedSource);
  return <>{spec.items.map((item, index) => {
    const url = safeHref(item.url);
    const marked = cited?.cardId === cardId && cited.index === index;
    const about = [item.source, item.date != null && item.date !== "" ? citedDate(item.date, { locale }) : undefined, item.locator].filter(Boolean).join(" · ");
    return <View key={index} accessibilityState={{ selected: marked }} style={{ gap: 2, paddingLeft: 8, borderLeftWidth: 3, borderColor: marked ? theme.accent : "transparent" }}>
      <Text selectable accessibilityRole={url ? "link" : "text"} onPress={url ? () => void Linking.openURL(url).catch(() => {}) : undefined}
        style={{ color: url ? theme.accent : theme.text, fontWeight: "600" }}>{index + 1}. {item.title}</Text>
      {about ? <Text style={{ color: theme.muted, fontSize: 13 }}>{about}</Text> : null}
      {item.snippet ? <Text selectable style={{ color: theme.text }}>{item.snippet}</Text> : null}
    </View>;
  })}</>;
}

const addresses = (value: string) => value.split(",").map((one) => one.trim()).filter(Boolean);

export function EmailDraft({ spec, theme, words, partial }: { spec: EmailCard; theme: ChatTheme; words: CardWords; partial: boolean }) {
  const { onSendEmail } = useContext(CardHandlersContext);
  const [draft, setDraft] = useState<{ to: string; cc: string; subject: string; body: string }>();
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  // Until the person types, the card's own words show, so a draft that is still arriving keeps filling in.
  const now = draft ?? { to: spec.to.join(", "), cc: (spec.cc ?? []).join(", "), subject: spec.subject, body: spec.body };
  const edited: EmailCard = {
    kind: "email", to: addresses(now.to), subject: now.subject, body: now.body,
    ...(addresses(now.cc).length ? { cc: addresses(now.cc) } : {}),
    ...(spec.bcc?.length ? { bcc: spec.bcc } : {}),
  };
  const mailto = buildMailto(edited);
  const layout = useChatLayout();
  const field = (key: keyof typeof now, label: string, multiline = false) => <View style={{ gap: 4 }}>
    <Text style={{ color: theme.muted, fontSize: 13 }}>{label}</Text>
    <TextInput accessibilityLabel={label} value={now[key]} multiline={multiline} editable={!partial && state !== "sent"} autoCapitalize={key === "to" || key === "cc" ? "none" : "sentences"}
      onChangeText={(value) => setDraft({ ...now, [key]: value })}
      style={{ color: theme.text, borderWidth: 1, borderColor: theme.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8,
        minHeight: multiline ? 140 : layout.touchTarget, textAlignVertical: multiline ? "top" : "center" }} />
  </View>;
  const send = async () => {
    setState("sending");
    try {
      await onSendEmail!(edited);
      setState("sent");
    } catch {
      setState("failed");
    }
  };
  return <View style={{ gap: 8 }}>
    {field("to", words.emailTo)}
    {field("cc", words.emailCc)}
    {spec.bcc?.length ? <Text selectable style={{ color: theme.muted }}>Bcc: {spec.bcc.join(", ")}</Text> : null}
    {field("subject", words.emailSubject)}
    {field("body", words.emailBody, true)}
    {/* Said before the press: a mail app drops the tail without a word. */}
    {mailto.mayTruncate ? <Text accessibilityRole="alert" style={{ color: theme.danger }}>{words.emailTooLong(mailto.length)}</Text> : null}
    {partial ? null : <CardActions theme={theme} words={words} title={edited.subject} text={() => `Subject: ${edited.subject}\n\n${edited.body}`}>
      <CardButton theme={theme} label={words.emailOpenMail} primary={!onSendEmail} onPress={() => void Linking.openURL(mailto.href).catch(() => setState("failed"))} />
      {onSendEmail ? <CardButton theme={theme} primary disabled={state === "sending" || state === "sent"}
        label={state === "sending" ? words.emailSending : state === "sent" ? words.emailSent : words.send} onPress={() => void send()} /> : null}
    </CardActions>}
    {state === "failed" ? <Text accessibilityRole="alert" style={{ color: theme.danger }}>{words.sendFailed}</Text> : null}
  </View>;
}

export function DiffView({ spec, theme, words }: { spec: Extract<BuiltinCard, { kind: "diff" }>; theme: ChatTheme; words: CardWords }) {
  const rows = diffLines(spec.before.split("\n"), spec.after.split("\n"));
  const text = rows.map((row) => `${row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "} ${row.text}`).join("\n");
  return <>
    <Folded text={text} theme={theme} words={words}>{(shown) => <ScrollView horizontal>
      <View>
        {shown.split("\n").map((line, index) => <Text selectable key={index}
          style={{ fontFamily: "monospace", color: line.startsWith("+") ? theme.accent : line.startsWith("-") ? theme.danger : theme.text }}>{line}</Text>)}
      </View>
    </ScrollView>}</Folded>
    <CardActions theme={theme} words={words} title={spec.title} text={() => text} />
  </>;
}
