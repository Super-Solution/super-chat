// A card someone else draws: a plugin's mount, or a component a framework package wrapped. This owns its element, keeps
// it up to date, and takes a failure without taking the conversation down.

import type { CardMount, CardMountContext, CardMountHandle, HostTheme, ThemeToken } from "@supersolutions/super-protocol";
import { h, view } from "./dom.js";
import type { CardProps } from "./card.js";

const TOKENS: readonly (readonly [ThemeToken, string])[] = [
  ["background", "--sc-bg"], ["surface", "--sc-surface"], ["surface-raised", "--sc-surface-2"], ["border", "--sc-border"],
  ["text", "--sc-text"], ["text-muted", "--sc-text-muted"], ["accent", "--sc-accent"], ["accent-contrast", "--sc-accent-contrast"],
  ["positive", "--sc-positive"], ["negative", "--sc-negative"], ["warning", "--sc-warning"], ["info", "--sc-info"],
  ["font-sans", "--sc-sans"], ["font-mono", "--sc-mono"], ["radius", "--sc-radius"],
];

function mode(): "light" | "dark" {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark" || attr === "light") return attr;
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function hostTheme(el: Element): HostTheme {
  const style = getComputedStyle(el);
  const tokens: HostTheme["tokens"] = {};
  for (const [token, variable] of TOKENS) {
    const found = style.getPropertyValue(variable).trim();
    if (found) tokens[token] = found;
  }
  return { mode: mode(), tokens };
}

function contextOf(el: HTMLElement, { card, spec, respond, answered, partial, placement }: CardProps): CardMountContext {
  return {
    theme: mode(),
    placement: placement ?? "inline",
    hostTheme: hostTheme(el),
    ...(navigator.language ? { locale: navigator.language } : {}),
    ...(partial ? { partial: true } : {}),
    ...(respond && !answered ? { respond: (action) => respond({ ...action, kind: spec.kind, cardId: card.id, ...(card.callId ? { callId: card.callId } : {}) }) } : {}),
  };
}

type State = { handle?: CardMountHandle; failed: boolean; started: boolean; seen?: string; release?: () => void; props?: CardProps };

export function fallback(spec: unknown) {
  const text = (key: "alt" | "title") => {
    const found = spec && typeof spec === "object" ? (spec as Record<string, unknown>)[key] : undefined;
    return typeof found === "string" && found.trim() ? found.trim() : undefined;
  };
  const alt = text("alt");
  const title = text("title");
  return alt
    ? h("figure", { class: "sc-card sc-card--fallback" }, title ? h("figcaption", { class: "sc-card__title" }, title) : null, h("p", { class: "sc-card__alt" }, alt), h("p", { class: "sc-muted sc-card__footnote" }, "Shown as text because this card couldn’t load."))
    : h("div", { class: "sc-card sc-card--fallback", role: "note" }, h("strong", null, title ? `“${title}” couldn’t load.` : "This card couldn’t load."));
}

export const mounted = view<CardProps & { mount: CardMount }, State>({
  state: () => ({ failed: false, started: false }),
  render: (props, state) => {
    state.props = props;
    return state.failed ? fallback(props.spec) : h("div", { class: "sc-plugin-card", "data-placement": props.placement ?? "inline", external: true });
  },
  effect: (el, props, state, api) => {
    const host = el;
    if (state.failed) return;
    const fail = (error: unknown) => {
      console.error(`[super-chat] Card "${props.spec.kind}" (${props.card.id}) failed to render.`, error);
      state.failed = true;
      state.release?.();
      api.redraw();
    };
    const signature = JSON.stringify([props.spec, props.partial, props.answered, props.placement]);
    if (!state.started) {
      state.started = true;
      state.seen = signature;
      try {
        const handle: unknown = props.mount(host, props.spec, contextOf(host, props));
        const usable = typeof (handle as CardMountHandle | null)?.update === "function" && typeof (handle as CardMountHandle).destroy === "function";
        if (!usable) return fail(new TypeError("A card mount must return { update, destroy } synchronously."));
        state.handle = handle as CardMountHandle;
      } catch (error) {
        return fail(error);
      }
      // Card links: a mount that answers `ref` is found by the id its spec names, or the card's own.
      const specId = (props.spec as { id?: unknown }).id;
      const ids = [...new Set([typeof specId === "string" ? specId : "", props.card.id].filter(Boolean))];
      const target = (ref: Parameters<NonNullable<CardMountHandle["ref"]>>[0], event: Parameters<NonNullable<CardMountHandle["ref"]>>[1]) => {
        if (!state.handle?.ref) return { ok: false as const, code: "ref_unsupported", reason: "this card does not take references." };
        try {
          return state.handle.ref(ref, event);
        } catch {
          return { ok: false as const, code: "ref_failed", reason: "this card could not show that." };
        }
      };
      for (const id of ids) props.env.targets.set(id, target);
      const retheme = () => {
        try {
          state.handle?.update(state.props!.spec, contextOf(host, state.props!));
        } catch (error) {
          fail(error);
        }
      };
      const observer = new MutationObserver(retheme);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
      const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
      media?.addEventListener("change", retheme);
      state.release = () => {
        observer.disconnect();
        media?.removeEventListener("change", retheme);
        for (const id of ids) if (props.env.targets.get(id) === target) props.env.targets.delete(id);
        const handle = state.handle;
        state.handle = undefined;
        state.release = undefined;
        try {
          handle?.destroy();
        } catch (error) {
          console.error("[super-chat]", error);
        }
      };
    } else if (signature !== state.seen) {
      state.seen = signature;
      try {
        state.handle?.update(props.spec, contextOf(host, props));
      } catch (error) {
        fail(error);
      }
    }
  },
  destroy: (state) => state.release?.(),
});
