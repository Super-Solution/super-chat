// Short notices over the screen: `createToasts()` holds them, `Toasts` draws them.

import { useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { useChatTheme, type ChatTheme } from "./theme.js";

export type ToastTone = "info" | "positive" | "warning" | "negative";
export type Toast = { id: number; message: string; tone: ToastTone };
export type ToastController = {
  get(): readonly Toast[];
  subscribe(listener: () => void): () => void;
  push(message: string, tone?: ToastTone): number;
  dismiss(id: number): void;
};

export function createToasts({ timeoutMs = 4000 }: { timeoutMs?: number } = {}): ToastController {
  let toasts: readonly Toast[] = [];
  let next = 1;
  const listeners = new Set<() => void>();
  const set = (value: readonly Toast[]) => {
    toasts = value;
    for (const listener of [...listeners]) listener();
  };
  const dismiss = (id: number) => set(toasts.filter((toast) => toast.id !== id));
  return {
    get: () => toasts,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    push: (message, tone = "info") => {
      const id = next++;
      set([...toasts, { id, message, tone }]);
      if (timeoutMs > 0) setTimeout(() => dismiss(id), timeoutMs);
      return id;
    },
    dismiss,
  };
}

const EDGE: Record<ToastTone, (theme: ChatTheme) => string> = {
  info: (theme) => theme.border,
  positive: (theme) => theme.accent,
  warning: (theme) => theme.accent,
  negative: (theme) => theme.danger,
};

export function Toasts({ toasts, theme: given }: { toasts: ToastController; theme?: ChatTheme }) {
  const theme = useChatTheme(given);
  const list = useSyncExternalStore(toasts.subscribe, toasts.get, toasts.get);
  if (!list.length) return null;
  return <View pointerEvents="box-none" accessibilityLiveRegion="polite" style={{ position: "absolute", left: 12, right: 12, top: 12, gap: 6 }}>
    {list.map((toast) => <Pressable key={toast.id} accessibilityRole="alert" onPress={() => toasts.dismiss(toast.id)}
      style={{ backgroundColor: theme.surface, borderWidth: 1, borderColor: EDGE[toast.tone](theme), borderRadius: 10, padding: 12 }}>
      <Text style={{ color: toast.tone === "negative" ? theme.danger : theme.text }}>{toast.message}</Text>
    </Pressable>)}
  </View>;
}
