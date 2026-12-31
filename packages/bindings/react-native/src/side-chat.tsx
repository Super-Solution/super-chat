// The side chat: a second conversation beside the main one, on a client of its own. Nothing said there is added to
// the main conversation, and closing it keeps it.

import { useEffect, useRef, useState } from "react";
import { Modal, Pressable, Text, View } from "react-native";
import { AgentClient } from "@supersolutions/super-chat-client";
import { AgentProvider, useAgentClient } from "@supersolutions/super-chat-react";
import { sideChatConfigFrom, type LabelsOverride } from "@supersolutions/super-chat-ui-core";
import { Composer, ZH_TW_COMPOSER_LABELS, type ComposerProps } from "./composer.js";
import { nativeLabels } from "./labels.js";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";
import { Thread, type ThreadProps } from "./thread.js";

export type SideChatProps = {
  visible: boolean;
  onClose: () => void;
  /** Make the side client yourself. Without it, the main client's settings are copied into a thread that is not saved. */
  createClient?: () => AgentClient;
  /** Words from the main conversation to ask about. They are quoted into the composer each time they change. */
  quote?: string;
  theme?: ChatTheme;
  locale?: string;
  strings?: LabelsOverride;
  thread?: Omit<ThreadProps, "theme" | "locale" | "strings">;
  composer?: Omit<ComposerProps, "theme" | "value" | "onChangeText">;
};

const quoted = (words: string) => `${words.trim().split("\n").map((line) => `> ${line}`).join("\n")}\n\n`;

export function SideChat({ visible, onClose, createClient, quote, theme, locale, strings, thread, composer }: SideChatProps) {
  const main = useAgentClient();
  const colors = useChatTheme(theme);
  const layout = useChatLayout();
  const words = nativeLabels(locale, strings);
  const [side, setSide] = useState<AgentClient>();
  const [draft, setDraft] = useState("");
  const current = useRef<AgentClient | undefined>(undefined);
  current.current = side;
  const make = () => (createClient ? createClient() : new AgentClient(sideChatConfigFrom(main)));

  useEffect(() => {
    if (visible && !current.current) setSide(make());
  }, [visible]);
  useEffect(() => {
    if (quote?.trim()) setDraft(quoted(quote));
  }, [quote]);
  // A run in the side chat must not outlive the screen.
  useEffect(() => () => current.current?.stop(), []);

  const restart = () => {
    side?.stop();
    setDraft("");
    setSide(make());
  };
  const button = (label: string, onPress: () => void) => <Pressable accessibilityRole="button" onPress={onPress} hitSlop={8}
    style={{ minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 10 }}>
    <Text style={{ color: colors.accent }}>{label}</Text>
  </Pressable>;

  return <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: layout.gutter }}>
        <Text accessibilityRole="header" style={{ flex: 1, color: colors.text, fontSize: 17, fontWeight: "700" }}>{words.sideChat}</Text>
        {button(words.sideChatNew, restart)}
        {button(words.sideChatClose, onClose)}
      </View>
      {side ? <AgentProvider client={side}>
        <View style={{ flex: 1 }}>
          <Thread theme={colors} locale={locale} strings={strings} welcome={{ text: words.sideChatEmpty }} {...thread} />
        </View>
        <Composer theme={colors} value={draft} onChangeText={setDraft}
          labels={{ ...(locale && /^zh[-_](hant|tw|hk|mo)/i.test(locale) ? ZH_TW_COMPOSER_LABELS : undefined), input: words.sideChatPlaceholder }}
          strings={words} {...composer} />
      </AgentProvider> : null}
    </View>
  </Modal>;
}
