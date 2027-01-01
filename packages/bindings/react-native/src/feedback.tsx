// The form that opens when a reader marks an answer bad: the host's reasons, an optional note, and, only if the host
// asks, a consent that starts unchecked and that only the reader checks.

import { useState } from "react";
import { Pressable, Switch, Text, TextInput, View } from "react-native";
import { normalizeFeedback, type FeedbackDetail, type FeedbackReason, type Message } from "@supersolutions/super-harness-core";
import { feedbackFormLabelsEn, feedbackFormLabelsZhTW, type FeedbackFormLabels } from "@supersolutions/super-chat-ui-core";
import { useChatLayout, type ChatTheme } from "./theme.js";

export type NativeFeedbackForm = {
  /** The reasons offered, in the order shown. */
  reasons: readonly FeedbackReason[];
  /** Show the free note. Default true. */
  note?: boolean;
  /** Ask whether the team may read this question and answer. Absent: not asked, and `share` is always false. */
  share?: { label: string; hint?: string };
  /** What the reader said before, to start the form from. */
  initial?: (message: Message) => FeedbackDetail | undefined;
  labels?: Partial<FeedbackFormLabels>;
};

export function FeedbackForm({ config, initial, theme, locale, onSubmit, onCancel, onTakeBack }: {
  config: NativeFeedbackForm;
  initial?: FeedbackDetail;
  theme: ChatTheme;
  locale?: string;
  /** May reject: the form stays open and shows the error's message. */
  onSubmit: (detail: FeedbackDetail) => void | Promise<void>;
  onCancel: () => void;
  onTakeBack?: () => void | Promise<void>;
}) {
  const layout = useChatLayout();
  const words = { ...(locale && /^zh[-_](hant|tw|hk|mo)/i.test(locale) ? feedbackFormLabelsZhTW : feedbackFormLabelsEn), ...config.labels };
  const [picked, setPicked] = useState<readonly string[]>(initial?.reasons ?? []);
  const [note, setNote] = useState(initial?.note ?? "");
  const [share, setShare] = useState(initial?.share ?? false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const run = async (work: () => void | Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      setProblem(error instanceof Error && error.message ? error.message : words.failed);
      setBusy(false);
    }
  };
  const submit = () => {
    const detail = normalizeFeedback("down", { reasons: [...picked], note: config.note === false ? "" : note, share: config.share ? share : false }, config.reasons.map((reason) => reason.key));
    void run(() => onSubmit({ reasons: detail.reasons, note: detail.note, share: detail.share }));
  };
  const button = (label: string, onPress: () => void) => <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy} onPress={onPress}
    style={{ minHeight: layout.touchTarget, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: theme.border, opacity: busy ? 0.5 : 1 }}>
    <Text style={{ color: theme.text }}>{label}</Text>
  </Pressable>;

  return <View style={{ gap: 8, borderTopWidth: 1, borderColor: theme.border, paddingTop: 8 }}>
    <Text style={{ color: theme.muted, fontSize: 13 }}>{words.reasons}</Text>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {config.reasons.map((reason) => {
        const on = picked.includes(reason.key);
        return <Pressable key={reason.key} accessibilityRole="checkbox" accessibilityState={{ checked: on }} hitSlop={6}
          onPress={() => setPicked(on ? picked.filter((key) => key !== reason.key) : [...picked, reason.key])}
          style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: on ? theme.accent : theme.border }}>
          <Text style={{ color: on ? theme.accent : theme.text, fontSize: 13 }}>{reason.label}</Text>
        </Pressable>;
      })}
    </View>
    {config.note === false ? null : <TextInput multiline value={note} onChangeText={setNote} accessibilityLabel={words.note} placeholder={words.note} placeholderTextColor={theme.muted}
      style={{ color: theme.text, borderWidth: 1, borderColor: theme.border, borderRadius: 8, padding: 8 }} />}
    {config.share ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Switch value={share} onValueChange={setShare} accessibilityLabel={config.share.label} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: theme.text }}>{config.share.label}</Text>
        {config.share.hint ? <Text style={{ color: theme.muted, fontSize: 13 }}>{config.share.hint}</Text> : null}
      </View>
    </View> : null}
    {problem ? <Text accessibilityRole="alert" style={{ color: theme.danger }}>{problem}</Text> : null}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {button(words.send, submit)}
      {button(words.cancel, onCancel)}
      {onTakeBack ? button(words.takeBack, () => void run(onTakeBack)) : null}
    </View>
  </View>;
}
