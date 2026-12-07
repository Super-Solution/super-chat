import type { Card } from "@supersolutions/super-chat-core";
import { describe, expect, it, vi } from "vitest";
import { createNativeCardProps, type NativeCardResponse } from "./native-card-contract.js";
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
