import type { ComponentType } from "react";
import type { Card, CardAction, CardKindDefinition, CardRefHost, CardRegistry } from "@supersolutions/super-harness-core";
import type { ChatTheme } from "./theme.js";

type Mode = "light" | "dark";
type Placement = NonNullable<Card["placement"]>;
type ThemeToken =
  | "background" | "surface" | "surface-raised" | "border" | "text" | "text-muted"
  | "accent" | "accent-contrast" | "positive" | "negative" | "warning" | "info"
  | "font-sans" | "font-mono" | "radius";

export type NativeCardResponse = Pick<CardAction, "type" | "value">;
export type NativeCardRefHandle = CardRefHost;

export interface NativeCardPresentation {
  theme: Mode;
  placement?: Placement;
  locale?: string;
  partial?: boolean;
}

export interface NativeCardContext extends NativeCardPresentation {
  hostTheme?: { mode: Mode; tokens: Partial<Record<ThemeToken, string>> };
  respond?: (reply: NativeCardResponse) => void;
}

/** Structurally compatible with Protocol's unpublished chat-native entry. */
export interface NativeCardProps<Spec = unknown> {
  spec: Spec;
  context: NativeCardContext;
  /** Report the handle when it is ready and clear it with null when it unmounts. */
  registerRef?: (handle: NativeCardRefHandle | null) => void;
}

export interface NativeCardRenderer<Renderer = ComponentType<NativeCardProps>>
  extends Pick<CardKindDefinition, "kind" | "validate" | "interactive"> {
  Component: Renderer;
}

type KindRules = Pick<CardKindDefinition, "validate" | "interactive">;

/**
 * Which registration decides whether a card is valid and interactive: a built-in kind's own, then the host's card
 * registry (where plugin and custom kinds are registered, with their schema types enforced), then the native
 * renderer's. A kind none of them knows is unsupported.
 */
export function resolveCardRules(
  kind: string | undefined,
  builtins: ReadonlyMap<string, KindRules>,
  cards: Pick<CardRegistry, "get"> | null | undefined,
  renderer: KindRules | undefined,
): KindRules | undefined {
  if (!kind) return undefined;
  return builtins.get(kind) ?? cards?.get(kind) ?? renderer;
}

/** Called after the kind's validator has accepted the card spec. */
export function createNativeCardProps({
  card, theme, mode, placement = card.placement ?? "inline", locale, partial = false,
  interactive, onRespond, registerRef,
}: {
  card: Card;
  theme: ChatTheme;
  mode: Mode;
  /** Actual presentation surface. Omit to use the card's requested placement. */
  placement?: Placement;
  locale?: string;
  partial?: boolean;
  interactive?: boolean;
  /** Only provided by the host for a live card. */
  onRespond?: (action: Omit<CardAction, "at">) => void;
  registerRef?: NativeCardProps["registerRef"];
}): NativeCardProps {
  const context: NativeCardContext = {
    theme: mode,
    hostTheme: {
      mode,
      tokens: {
        surface: theme.surface,
        border: theme.border,
        text: theme.text,
        "text-muted": theme.muted,
        accent: theme.accent,
        "accent-contrast": theme.onAccent,
        negative: theme.danger,
      },
    },
    placement,
    partial,
  };
  const resolvedLocale = locale?.trim();
  if (resolvedLocale) context.locale = resolvedLocale;
  if (onRespond && interactive && !partial && !card.expired && !card.action && placement === "inline") {
    context.respond = (reply) => onRespond({
      ...reply,
      cardId: card.id,
      callId: card.callId,
      kind: card.spec.kind,
    });
  }
  return registerRef ? { spec: card.spec, context, registerRef } : { spec: card.spec, context };
}
