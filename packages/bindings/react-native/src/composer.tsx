import { useRef, useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Pressable, Text, TextInput, View } from "react-native";
import { useAgentClient, useAgentState, useAttachments } from "@supersolutions/super-chat-react";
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
};

/** A multiline native input. The keyboard's return key stays a newline; only the explicit action sends. */
export function Composer({ theme, value, onChangeText, labels, onAddAttachment, accessory, keyboardVerticalOffset }: ComposerProps) {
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
          onChangeText={changeDraft}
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
