// The agent's widgets as native views: the reasoning block, a turn's to-do list and the run's plan.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Platform, Pressable, Text, View } from "react-native";
import { enLabels, thinkingLines, type Labels } from "@supersolutions/super-chat-ui-core";
import { useReducedMotion } from "./reduced-motion.js";
import { useChatLayout, useChatTheme, type ChatTheme } from "./theme.js";

type Common = { theme?: ChatTheme; labels?: Labels };

function Head({ title, detail, open, onPress, theme }: { title: string; detail?: ReactNode; open: boolean; onPress?: () => void; theme: ChatTheme }) {
  const { touchTarget } = useChatLayout();
  return <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} disabled={!onPress} onPress={onPress}
    style={{ minHeight: touchTarget, flexDirection: "row", alignItems: "center", gap: 8 }}>
    <Text style={{ color: theme.muted, flexShrink: 1 }}>{title}</Text>
    {detail}
    {onPress ? <Text style={{ color: theme.muted }}>{open ? "▴" : "▾"}</Text> : null}
  </Pressable>;
}

/** What the model thought: open while it arrives, folded into one line afterwards. */
export function Thinking({ text, streaming = false, elapsedMs, theme: given, labels = enLabels }: Common & { text: string; streaming?: boolean; elapsedMs?: number }) {
  const theme = useChatTheme(given);
  const [open, setOpen] = useState(false);
  const lines = thinkingLines(text);
  if (!lines.length) return null;
  const seconds = elapsedMs === undefined ? undefined : Math.max(1, Math.round(elapsedMs / 1000));
  const title = streaming ? labels.thinking : seconds === undefined ? labels.thought : labels.thoughtFor(String(seconds));
  const shown = streaming ? lines.slice(-3) : open ? lines : [];
  return <View>
    <Head theme={theme} title={title} open={streaming || open} onPress={streaming ? undefined : () => setOpen((was) => !was)} />
    {shown.length ? <View style={{ gap: 4, borderLeftWidth: 2, borderColor: theme.border, paddingLeft: 10 }}>
      {shown.map((line, index) => <Text key={index} selectable style={{ color: theme.muted, fontSize: 14, lineHeight: 20 }}>{line}</Text>)}
    </View> : null}
  </View>;
}

export type TodoItem = { label: string; status?: "todo" | "active" | "done" | "blocked" };

const TODO_MARKS = { todo: "○", active: "➔", done: "✓", blocked: "!" } as const;

export function TodoList({ items, title, defaultCollapsed = false, theme: given, labels = enLabels }: Common & { items: readonly TodoItem[]; title?: string; defaultCollapsed?: boolean }) {
  const theme = useChatTheme(given);
  const [open, setOpen] = useState(!defaultCollapsed);
  const done = items.filter((item) => item.status === "done").length;
  return <View style={{ gap: 4 }}>
    <Head theme={theme} title={title ?? labels.todos} open={open} onPress={() => setOpen((was) => !was)} detail={<Text style={{ color: theme.text }}>{done}/{items.length}</Text>} />
    {open ? items.map((item, index) => {
      const status = item.status ?? "todo";
      return <View key={index} style={{ flexDirection: "row", gap: 8 }}>
        <Text style={{ color: status === "blocked" ? theme.danger : theme.accent, width: 16 }}>{TODO_MARKS[status]}</Text>
        <Text style={{ flex: 1, color: status === "done" ? theme.muted : theme.text, textDecorationLine: status === "done" ? "line-through" : "none" }}>{item.label}</Text>
      </View>;
    }) : null}
  </View>;
}

export type PlanStep = { label: string; detail?: string; status?: "pending" | "active" | "done" | "failed" | "skipped" };

const PLAN_MARKS = { pending: "○", active: "◉", done: "✓", failed: "✕", skipped: "–" } as const;

export function PlanProgress({ steps, title, defaultCollapsed = false, static: pinned = false, theme: given, labels = enLabels }: Common & { steps: readonly PlanStep[]; title?: string; defaultCollapsed?: boolean; static?: boolean }) {
  const theme = useChatTheme(given);
  const [folded, setFolded] = useState(defaultCollapsed);
  const open = pinned || !folded;
  const name = title ?? labels.progress;
  const settled = steps.filter((step) => step.status === "done" || step.status === "skipped" || step.status === "failed").length;
  const failed = steps.some((step) => step.status === "failed");
  const summary = failed ? labels.blocked : steps.length && settled === steps.length ? labels.complete : (steps.find((step) => step.status === "active")?.label ?? name);
  return <View style={{ gap: 6 }} accessibilityLabel={labels.planStatus(name, settled, steps.length, summary)}>
    <Head theme={theme} title={open ? name : summary} open={open} onPress={pinned ? undefined : () => setFolded(open)} detail={<Text style={{ color: theme.text }}>{settled}/{steps.length}</Text>} />
    <View style={{ flexDirection: "row", gap: 3 }}>
      {steps.map((step, index) => <View key={index} style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: step.status === "failed" ? theme.danger : step.status === "done" || step.status === "skipped" ? theme.accent : theme.border }} />)}
    </View>
    {open ? steps.map((step, index) => {
      const status = step.status ?? "pending";
      return <View key={index} style={{ flexDirection: "row", gap: 8 }}>
        <Text style={{ color: status === "failed" ? theme.danger : theme.accent, width: 16 }}>{PLAN_MARKS[status]}</Text>
        <View style={{ flex: 1 }}>
          <Text style={{ color: status === "pending" ? theme.muted : theme.text }}>{step.label}</Text>
          {step.detail ? <Text style={{ color: theme.muted, fontSize: 13 }}>{step.detail}</Text> : null}
        </View>
      </View>;
    }) : null}
  </View>;
}

/** A small pulsing dot for "the agent is doing something". Still when the device asks for less motion. */
export function Orb({ size = 20, theme: given, label, labels = enLabels }: Common & { size?: number; label?: string }) {
  const theme = useChatTheme(given);
  const still = useReducedMotion();
  const pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (still) {
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.35, duration: 700, useNativeDriver: Platform.OS !== "web" }),
      Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: Platform.OS !== "web" }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [still, pulse]);
  return <Animated.View accessible accessibilityRole="progressbar" accessibilityLabel={label ?? labels.thinking}
    style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: theme.accent, opacity: pulse, transform: [{ scale: pulse }] }} />;
}
