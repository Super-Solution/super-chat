import { useRef, useState } from "react";
import { Pressable, Switch, Text, TextInput, View } from "react-native";
import type { BuiltinCard } from "@supersolutions/super-chat-core";
import type { NativeCardProps } from "./card.js";
import { useChatLayout, type ChatTheme } from "./theme.js";

type Decision = Extract<BuiltinCard, { kind: "choice" | "confirm" | "form" | "editreview" }>;
type Props = NativeCardProps & { spec: Decision };

function Button({ label, theme, disabled, selected, danger, onPress }: {
  label: string; theme: ChatTheme; disabled?: boolean; selected?: boolean; danger?: boolean; onPress: () => void;
}) {
  const { touchTarget } = useChatLayout();
  const color = danger ? theme.danger : selected ? theme.onAccent : theme.text;
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected }} disabled={disabled}
    onPress={onPress} style={{
      minHeight: touchTarget, justifyContent: "center", paddingHorizontal: 12, paddingVertical: 8,
      borderRadius: 8, borderWidth: 1, borderColor: theme.border,
      backgroundColor: selected ? theme.accent : theme.surface, opacity: disabled && !selected ? 0.6 : 1,
    }}>
    <Text style={{ color }}>{label}</Text>
  </Pressable>;
}

export function Interactive({ card, spec, theme, respond }: Props) {
  const answered = card.action;
  const sent = useRef(false);
  const [locked, setLocked] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [accepted, setAccepted] = useState(() => new Set(
    spec.kind === "editreview" ? spec.hunks.map(hunk => hunk.index) : [],
  ));
  const [draft, setDraft] = useState<Record<string, unknown>>(() => Object.fromEntries(
    spec.kind === "form" ? spec.fields.map(field => [field.name, field.value ?? (field.type === "boolean" ? false : "")]) : [],
  ));
  const disabled = !respond || locked || Boolean(answered);
  const submit: NonNullable<NativeCardProps["respond"]> = reply => {
    if (disabled || sent.current) return;
    sent.current = true;
    setLocked(true);
    respond?.(reply);
  };
  const ink = { color: theme.text };
  const cancel = <Button label={spec.kind === "confirm" ? spec.cancelLabel ?? "Cancel" : "Cancel"}
    theme={theme} disabled={disabled} onPress={() => submit({ type: "cancel" })} />;
  const title = spec.title ? <Text accessibilityRole="header" style={{ ...ink, fontWeight: "600" }}>{spec.title}</Text> : null;

  if (spec.kind === "confirm") return <View style={{ gap: 8 }}>
    {title}
    {spec.description ? <Text style={ink}>{spec.description}</Text> : null}
    {spec.summary.map((item, index) => <Text key={index} style={ink}>{item.label} · {item.value}</Text>)}
    {answered ? <Text style={ink}>{answered.type === "confirm" ? "Confirmed" : "Cancelled"}</Text> : <>
      <Button label={spec.confirmLabel ?? "Confirm"} theme={theme} disabled={disabled} danger={spec.danger}
        onPress={() => submit({ type: "confirm" })} />
      {cancel}
    </>}
  </View>;

  if (spec.kind === "choice") {
    const stored = answered?.value as { selected?: string[] } | undefined;
    const selection = stored?.selected ?? selected;
    const choose = (ids: string[]) => submit({ type: "select", value: { selected: ids } });
    return <View style={{ gap: 8 }}>
      {title}
      {spec.prompt ? <Text style={ink}>{spec.prompt}</Text> : null}
      {spec.options.map(option => {
        const checked = selection.includes(option.id);
        return <View key={option.id} style={{ gap: 4 }}>
          <Button label={option.label} theme={theme} disabled={disabled || option.disabled} selected={checked}
            onPress={() => {
              if (!spec.multiple) choose([option.id]);
              else setSelected(ids => ids.includes(option.id) ? ids.filter(id => id !== option.id) : [...ids, option.id]);
            }} />
          {option.description ? <Text style={ink}>{option.description}</Text> : null}
          {option.disabledReason ? <Text style={{ color: theme.muted }}>{option.disabledReason}</Text> : null}
          {option.meta?.map((item, index) => <Text key={index} style={ink}>{item.label} · {item.value}</Text>)}
        </View>;
      })}
      {answered?.type === "cancel" ? <Text style={ink}>Cancelled</Text> : null}
      {!answered && spec.multiple ? <Button label="Submit" theme={theme} disabled={disabled || selected.length === 0}
        onPress={() => choose(selected)} /> : null}
      {!answered ? cancel : null}
    </View>;
  }

  if (spec.kind === "editreview") {
    const recorded = answered?.value as { accepted?: number[] } | undefined;
    const checked = recorded?.accepted ? new Set(recorded.accepted) : accepted;
    return <View style={{ gap: 8 }}>
      {title}
      {spec.summary ? <Text style={ink}>{spec.summary}</Text> : null}
      {spec.hunks.map(hunk => <View key={hunk.index} style={{ gap: 4 }}>
        <Button label={`Change ${hunk.index + 1}`} theme={theme} disabled={disabled} selected={checked.has(hunk.index)}
          onPress={() => setAccepted(current => {
            const next = new Set(current);
            if (next.has(hunk.index)) next.delete(hunk.index);
            else next.add(hunk.index);
            return next;
          })} />
        <Text selectable style={{ color: theme.danger }}>{hunk.removed.map(line => `− ${line}`).join("\n")}</Text>
        <Text selectable style={{ color: theme.text }}>{hunk.added.map(line => `+ ${line}`).join("\n")}</Text>
      </View>)}
      {!answered ? <>
        <Button label="Apply selected changes" theme={theme} disabled={disabled || accepted.size === 0} onPress={() =>
          submit({ type: "submit", value: { accepted: [...accepted].sort((a, b) => a - b) } })} />
        <Button label="Keep original" theme={theme} disabled={disabled} onPress={() =>
          submit({ type: "submit", value: { accepted: [] } })} />
      </> : <Text style={ink}>{checked.size === 0 ? "Kept original" : "Applied changes"}</Text>}
    </View>;
  }

  const saved = answered?.type === "submit" && typeof answered.value === "object" && answered.value !== null
    ? answered.value as Record<string, unknown> : undefined;
  const values = saved ?? draft;
  const invalid = spec.fields.some(field => {
    const value = values[field.name];
    if (value === "" || value == null) return "required" in field && field.required;
    if (field.type !== "number") return false;
    const number = Number(value);
    return !Number.isFinite(number) || number < (field.min ?? -Infinity) || number > (field.max ?? Infinity);
  });
  const set = (name: string, value: unknown) => setDraft(form => ({ ...form, [name]: value }));
  return <View style={{ gap: 10 }}>
    {title}
    {spec.description ? <Text style={ink}>{spec.description}</Text> : null}
    {spec.fields.map(field => {
      const value = values[field.name];
      return <View key={field.name} style={{ gap: 4 }}>
        <Text style={ink}>{field.label}</Text>
        {field.type === "boolean" ? <Switch accessibilityLabel={field.label} disabled={disabled} value={value === true}
          onValueChange={next => set(field.name, next)} /> : field.type === "select" ? field.options.map(option =>
          <Button key={option.value} label={option.label} theme={theme} disabled={disabled}
            selected={value === option.value} onPress={() => set(field.name, option.value)} />,
        ) : <TextInput accessibilityLabel={field.label} editable={!disabled} value={String(value ?? "")}
          keyboardType={field.type === "number" ? "decimal-pad" : "default"} multiline={field.type === "textarea"}
          onChangeText={next => set(field.name, next)} style={{ ...ink, minHeight: 48, borderWidth: 1, borderColor: theme.border, borderRadius: 8, paddingHorizontal: 8 }} />}
      </View>;
    })}
    {answered?.type === "cancel" ? <Text style={ink}>Cancelled</Text> : null}
    {!answered ? <>
      <Button label={spec.submitLabel ?? "Submit"} theme={theme} disabled={disabled || invalid} onPress={() => {
        const submitted = Object.fromEntries(spec.fields.map(field => {
          const value = draft[field.name];
          return [field.name, field.type === "number" && value !== "" ? Number(value) : value];
        }));
        submit({ type: "submit", value: submitted });
      }} />
      {cancel}
    </> : null}
  </View>;
}
