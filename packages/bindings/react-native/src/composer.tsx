import { useRef, useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Pressable, Text, TextInput, View } from "react-native";
import { useThread } from "@supersolutions/super-chat-react";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";

export type ComposerProps = {
  theme?: ChatTheme;
  value: string;
  onChangeText: (value: string) => void;
  labels?: {
    input?: string;
    send?: string;
    stop?: string;
    stopping?: string;
    sendFailed?: string;
  };
  keyboardVerticalOffset?: number;
  accessory?: ReactNode;
};

/** A multiline native input. The keyboard's return key stays a newline; only the explicit action sends. */
export function Composer({ theme, value, onChangeText, labels, accessory, keyboardVerticalOffset }: ComposerProps) {
  const client = useThread();
  const colors = useChatTheme(theme);
  const layout = useChatLayout();
  const pending = useRef(false);
  const latestValue = useRef(value);
  const [sending, setSending] = useState(false);
  const [sendFailed, setSendFailed] = useState(false);
  const disabled = client.isRunning ? client.stopping : sending || !value.trim();

  function changeDraft(text: string) {
    latestValue.current = text;
    setSendFailed(false);
    onChangeText(text);
  }

  async function send() {
    if (client.isRunning) {
      if (!client.stopping) client.stop();
      return;
    }
    if (pending.current || disabled) return;
    pending.current = true;
    setSending(true);
    setSendFailed(false);
    latestValue.current = value;
    try {
      await client.send(value);
      if (latestValue.current === value) changeDraft("");
    } catch {
      setSendFailed(true);
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  return <KeyboardAvoidingView
    behavior={layout.keyboardBehavior === "padding" ? "padding" : undefined}
    keyboardVerticalOffset={keyboardVerticalOffset}
  >
    <View style={{ paddingHorizontal: layout.gutter, gap: 8, paddingVertical: 8, backgroundColor: colors.surface }}>
      {accessory}
      {sendFailed ? <Text accessibilityRole="alert" style={{ color: colors.danger }}>
        {labels?.sendFailed ?? "Could not send. Try again."}
      </Text> : null}
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: layout.adjacentTouchGap }}>
        <TextInput
          value={value}
          onChangeText={changeDraft}
          multiline
          submitBehavior="newline"
          accessibilityLabel={labels?.input ?? "Message"}
          placeholder={labels?.input ?? "Message"}
          placeholderTextColor={colors.muted}
          style={{
            flex: 1, minHeight: layout.composerMinHeight, maxHeight: layout.composerMaxHeight,
            borderColor: colors.border, borderWidth: 1, borderRadius: 16,
            color: colors.text, fontSize: 16, paddingHorizontal: 14, paddingVertical: 10,
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled, busy: sending || client.stopping }}
          disabled={disabled}
          onPress={() => void send()}
          style={{
            minHeight: layout.touchTarget, minWidth: layout.touchTarget, paddingHorizontal: 14,
            justifyContent: "center", alignItems: "center", borderRadius: 16,
            backgroundColor: colors.accent, opacity: disabled ? 0.5 : 1,
          }}
        >
          <Text style={{ color: colors.onAccent, fontWeight: "600" }}>
            {client.stopping ? labels?.stopping ?? "Stopping" : client.isRunning ? labels?.stop ?? "Stop" : labels?.send ?? "Send"}
          </Text>
        </Pressable>
      </View>
    </View>
  </KeyboardAvoidingView>;
}
