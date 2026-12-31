import { useMemo, useRef, useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Pressable, Text, TextInput, View } from "react-native";
import { useAgentClient, useAgentState, useAttachments, useTemporaryChat } from "@supersolutions/super-chat-react";
import { applyPick, enLabels, findTrigger, rankItems, suggestItems, type Labels } from "@supersolutions/super-chat-ui-core";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";

export type ComposerLabels = {
  input: string;
  send: string;
  stop: string;
  stopping: string;
  sendFailed: string;
  attachment: string;
  addAttachment: string;
  removeAttachment: (name: string) => string;
};

const EN: ComposerLabels = {
  input: "Message", send: "Send", stop: "Stop", stopping: "Stopping",
  sendFailed: "Could not send. Try again.", attachment: "Attachment",
  addAttachment: "Add attachment", removeAttachment: name => `Remove ${name}`,
};

export const ZH_TW_COMPOSER_LABELS: ComposerLabels = {
  input: "訊息", send: "送出", stop: "停止", stopping: "正在停止",
  sendFailed: "無法送出，請再試一次。", attachment: "附件",
  addAttachment: "加入附件", removeAttachment: name => `移除${name}`,
};

export type ComposerProps = {
  theme?: ChatTheme;
  value: string;
  onChangeText: (value: string) => void;
  labels?: Partial<ComposerLabels>;
  /** Opens the host's picker. Stage accepted files with the client attachment API. */
  onAddAttachment?: () => void;
  keyboardVerticalOffset?: number;
  accessory?: ReactNode;
  /** The menu `/` (skills) and `@` (tools) open. On unless `false`. */
  suggest?: boolean;
  /** Models to choose from. */
  models?: readonly (string | { id: string; label: string })[];
  model?: string;
  onModelChange?: (model: string) => void;
  /** Switches for tools or modes of your own. */
  toolToggles?: readonly { id: string; label: string; on: boolean; onChange: (on: boolean) => void }[];
  /** Draw the temporary-chat switch. */
  temporaryChat?: boolean;
  /** The strings of the temporary-chat switch and the menu. */
  strings?: Labels;
};

function Chip({ label, on, colors, onPress, role = "button" }: { label: string; on: boolean; colors: ChatTheme; onPress: () => void; role?: "button" | "switch" | "radio" }) {
  return <Pressable accessibilityRole={role} accessibilityState={{ checked: on, selected: on }} onPress={onPress} hitSlop={6}
    style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: on ? colors.accent : colors.border }}>
    <Text style={{ color: on ? colors.accent : colors.muted, fontSize: 13 }}>{label}</Text>
  </Pressable>;
}

/** A multiline native input. The keyboard's return key stays a newline; only the explicit action sends. */
export function Composer({ theme, value, onChangeText, labels, onAddAttachment, accessory, keyboardVerticalOffset, suggest = true, models, model, onModelChange, toolToggles, temporaryChat, strings = enLabels }: ComposerProps) {
  const client = useAgentClient();
  const threadId = useAgentState(state => state.id);
  const running = useAgentState(state => state.status === "running" || state.status === "awaiting-user");
  const stopping = useAgentState(state => state.stopping ?? false);
  const { attachments, remove } = useAttachments();
  const colors = useChatTheme(theme);
  const layout = useChatLayout();
  const words = { ...EN, ...labels };
  type Attempt = { owner: typeof client; threadId: string };
  const pending = useRef<Attempt | null>(null);
  const [sending, setSending] = useState<Attempt | null>(null);
  const [failure, setFailure] = useState<Attempt | null>(null);
  const matches = (attempt: Attempt | null) => attempt?.owner === client && attempt.threadId === threadId;
  const busy = matches(sending);
  const disabled = running ? stopping : busy || (!value.trim() && !attachments.length);

  const temporary = useTemporaryChat();
  const [caret, setCaret] = useState(value.length);
  const config = client.getConfig();
  // Read while a menu could be open, not on every streamed token.
  const items = useMemo(() => suggestItems(config.contextBuilder.skillRegistry?.list() ?? [], config.tools?.list() ?? []), [config, threadId]);
  const at = Math.min(caret, value.length);
  const trigger = suggest ? findTrigger(value, at, ["/", "@"]) : null;
  const offered = trigger ? rankItems(items[trigger.trigger as "/" | "@"], trigger.query) : [];
  const chips = [
    ...(models ?? []).map((entry) => {
      const { id, label } = typeof entry === "string" ? { id: entry, label: entry } : entry;
      return <Chip key={`model:${id}`} role="radio" colors={colors} label={label} on={(model ?? (typeof models![0] === "string" ? models![0] : models![0]!.id)) === id} onPress={() => onModelChange?.(id)} />;
    }),
    ...(toolToggles ?? []).map((toggle) => <Chip key={toggle.id} role="switch" colors={colors} label={toggle.label} on={toggle.on} onPress={() => toggle.onChange(!toggle.on)} />),
    ...(temporaryChat ? [<Chip key="temporary" role="switch" colors={colors} label={strings.temporaryChat} on={temporary.temporary} onPress={() => temporary.setTemporary(!temporary.temporary)} />] : []),
  ];

  function changeDraft(text: string) {
    setFailure(null);
    onChangeText(text);
  }

  async function send() {
    // Consult the client at the tap, since native presses may arrive before
    // the status subscription has had a chance to render the Stop button.
    const before = client.store.get();
    if (before.id !== threadId) return;
    if (client.isRunning) {
      if (running && !before.stopping) client.stop();
      return;
    }
    if (running || matches(pending.current) || (!value.trim() && !before.attachments.length)) return;
    const attempt = { owner: client, threadId };
    pending.current = attempt;
    setSending(attempt);
    setFailure(null);
    let accepted = false;
    try {
      // With no quote lookups, send appends the message synchronously before
      // awaiting the run. Only clear the draft once the client accepted it.
      const result = client.send(value.trim() ? value : []);
      const after = client.store.get();
      accepted = after.id === before.id && after.headId !== before.headId;
      if (accepted) changeDraft("");
      await result;
    } catch {
      if (!accepted && client.store.get().id === threadId) setFailure(attempt);
    } finally {
      if (pending.current === attempt) pending.current = null;
      setSending(current => current === attempt ? null : current);
    }
  }

  const primaryLabel = stopping ? words.stopping : running ? words.stop : words.send;

  return <KeyboardAvoidingView
    behavior={layout.keyboardBehavior === "padding" ? "padding" : undefined}
    keyboardVerticalOffset={keyboardVerticalOffset}
  >
    <View style={{ paddingHorizontal: layout.gutter, gap: 8, paddingVertical: 8, backgroundColor: colors.surface }}>
      {accessory}
      {offered.length ? <View accessibilityRole="menu" style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 10 }}>
        {offered.map((item) => <Pressable key={item.id} accessibilityRole="menuitem" style={{ minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 12 }}
          onPress={() => {
            const picked = applyPick(value, trigger!, at, item.id);
            changeDraft(picked.text);
            setCaret(picked.caret);
          }}>
          <Text numberOfLines={1} style={{ color: colors.text }}>{trigger!.trigger}{item.label}</Text>
          {item.hint ? <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 12 }}>{item.hint}</Text> : null}
        </Pressable>)}
      </View> : null}
      {chips.length ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>{chips}</View> : null}
      {matches(failure) ? <Text accessibilityRole="alert" style={{ color: colors.danger }}>
        {words.sendFailed}
      </Text> : null}
      {attachments.length > 0 ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {attachments.map((part, index) => {
          const name = part.type === "file" && part.filename ? part.filename : `${words.attachment} ${index + 1}`;
          return <Pressable key={index} accessibilityRole="button" accessibilityLabel={words.removeAttachment(name)}
            accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => remove(index)}
            style={{ maxWidth: "100%", minHeight: layout.touchTarget, justifyContent: "center", borderRadius: 8,
              borderWidth: 1, borderColor: colors.border, paddingHorizontal: 10 }}>
            <Text numberOfLines={1} style={{ color: colors.text }}>{name} ×</Text>
          </Pressable>;
        })}
      </View> : null}
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: layout.adjacentTouchGap }}>
        {onAddAttachment ? <Pressable accessibilityRole="button" accessibilityLabel={words.addAttachment}
          accessibilityState={{ disabled: busy }} disabled={busy} onPress={onAddAttachment}
          style={{ minHeight: layout.touchTarget, minWidth: layout.touchTarget, alignItems: "center", justifyContent: "center",
            borderRadius: 10, borderWidth: 1, borderColor: colors.border }}>
          <Text style={{ color: colors.text, fontSize: 20 }}>+</Text>
        </Pressable> : null}
        <TextInput
          value={value}
          onChangeText={(text) => {
            // The selection event can come after the text: assume the caret moved with what was typed.
            setCaret((before) => Math.max(0, before + text.length - value.length));
            changeDraft(text);
          }}
          onSelectionChange={(event) => setCaret(event.nativeEvent.selection.end)}
          multiline
          submitBehavior="newline"
          accessibilityLabel={words.input}
          placeholder={words.input}
          placeholderTextColor={colors.muted}
          style={{
            flex: 1, minHeight: layout.composerMinHeight, maxHeight: layout.composerMaxHeight,
            borderColor: colors.border, borderWidth: 1, borderRadius: 16,
            color: colors.text, fontSize: 16, paddingHorizontal: 14, paddingVertical: 10,
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={primaryLabel}
          accessibilityState={{ disabled, busy: running ? stopping : busy }}
          disabled={disabled}
          onPress={() => void send()}
          style={{
            minHeight: layout.touchTarget, minWidth: layout.touchTarget, paddingHorizontal: 14,
            justifyContent: "center", alignItems: "center", borderRadius: 16,
            backgroundColor: colors.accent, opacity: disabled ? 0.5 : 1,
          }}
        >
          <Text style={{ color: colors.onAccent, fontWeight: "600" }}>
            {primaryLabel}
          </Text>
        </Pressable>
      </View>
    </View>
  </KeyboardAvoidingView>;
}
