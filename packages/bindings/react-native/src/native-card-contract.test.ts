import { BUILTIN_CARDS, CardRegistry, defineCardKind, type Card } from "@supersolutions/super-harness-core";
import { describe, expect, it, vi } from "vitest";
import { createNativeCardProps, resolveCardRules, type NativeCardResponse } from "./native-card-contract.js";
import type { ChatTheme } from "./theme.js";

const theme: ChatTheme = {
  surface: "#fff", text: "#123", muted: "#345", border: "#567",
  userMessage: "#789", accent: "#123", onAccent: "#fff", danger: "#f00",
};
const card: Card = { id: "card", callId: "tool", spec: { kind: "host.example", title: "Sample" } };

describe("native card renderer props", () => {
  it("keeps the wire spec and forwards the theme, locale and reference lifecycle", () => {
    const registerRef = vi.fn();
    const props = createNativeCardProps({ card, theme, mode: "light", locale: " zh-TW ", registerRef });
    expect(props.spec).toBe(card.spec);
    expect(props.registerRef).toBe(registerRef);
    expect(props.context).toMatchObject({
      placement: "inline", locale: "zh-TW", theme: "light", partial: false,
      hostTheme: { mode: "light", tokens: { "text-muted": theme.muted, "accent-contrast": theme.onAccent, negative: theme.danger } },
    });
  });

  it("uses the validated envelope rather than ids supplied by the renderer", () => {
    const onRespond = vi.fn();
    const { context } = createNativeCardProps({ card, theme, mode: "dark", interactive: true, onRespond });
    const attempted = { type: "select", value: "accepted", cardId: "another", kind: "different" } as const;
    context.respond?.(attempted as NativeCardResponse);
    expect(onRespond).toHaveBeenCalledWith({ type: "select", value: "accepted", cardId: "card", callId: "tool", kind: "host.example" });
  });

  it.each([
    { interactive: false },
    { partial: true },
    { placement: "panel" as const },
    { placement: "document" as const },
    { card: { ...card, expired: true } },
    { card: { ...card, action: { cardId: "card", kind: "host.example", type: "cancel" as const, at: 0 } } },
  ])("does not expose a live response for %j", overrides => {
    const props = createNativeCardProps({ card, theme, mode: "light", interactive: true, onRespond: vi.fn(), ...overrides });
    expect(props.context.respond).toBeUndefined();
  });
});

describe("which registration rules a native card", () => {
  const builtins = new Map(BUILTIN_CARDS.map(definition => [definition.kind, definition]));
  const asked = defineCardKind({ kind: "host.ask", summary: "Asks.", schema: { type: "object", properties: { question: { type: "string" } } }, interactive: true });
  const cards = new CardRegistry([...BUILTIN_CARDS, asked]);
  const renderer = { validate: () => ({ ok: true as const }), interactive: false };

  it("takes a non-built-in kind's validator and interactive flag from the host's registry", () => {
    const rules = resolveCardRules("host.ask", builtins, cards, renderer);
    expect(rules?.interactive).toBe(true);
    expect(rules?.validate({ kind: "host.ask", question: 3 }).ok).toBe(false);
    expect(rules?.validate({ kind: "host.ask", question: "Go?" }).ok).toBe(true);
  });

  it("keeps a built-in kind's own rules and falls back to the renderer's", () => {
    expect(resolveCardRules("table", builtins, new CardRegistry([asked]), renderer)).toBe(builtins.get("table"));
    expect(resolveCardRules("host.other", builtins, cards, renderer)).toBe(renderer);
    expect(resolveCardRules("host.other", builtins, undefined, undefined)).toBeUndefined();
    expect(resolveCardRules(undefined, builtins, cards, renderer)).toBeUndefined();
  });
});
