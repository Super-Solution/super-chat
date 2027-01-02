// The card frame and what every card view takes.

import type { Card, CardPlacement, CardSpec } from "@supersolutions/super-harness-core";
import { formatDelta, formatValue } from "@supersolutions/super-chat-ui-core";
import { h, view, type Child, type VNode } from "./dom.js";
import type { Env, Respond } from "./env.js";

export type CardProps<S extends CardSpec = CardSpec> = {
  env: Env;
  spec: S;
  card: Card;
  respond?: Respond;
  answered?: boolean;
  partial?: boolean;
  placement?: CardPlacement;
  key?: string | number;
};

export type CardRender = (props: CardProps<any>) => VNode;

type RootOptions = { class?: string; interactive?: boolean; waiting?: boolean; danger?: boolean; tag?: string } & Record<string, unknown>;

export function root({ class: extra, interactive, waiting, danger, tag = "div", ...rest }: RootOptions, ...children: Child[]): VNode {
  const name = ["sc-card", interactive ? "sc-card--interactive" : "", danger ? "sc-card--danger" : "", extra ?? ""].filter(Boolean).join(" ");
  return h(tag, { class: name, "data-waiting": interactive && waiting ? "" : undefined, ...rest }, ...children);
}

export function header(title: Child, aside?: Child, titleTag = "div"): Child {
  const named = title ? h(titleTag, { class: "sc-card__title" }, title) : null;
  return aside === undefined ? named : h("div", { class: "sc-card__head" }, named ?? h("span"), aside);
}

export const body = (name: string, props: Record<string, unknown>, ...children: Child[]): VNode =>
  h((props["tag"] as string) ?? "div", { ...props, tag: undefined, class: name ? `sc-card__body ${name}` : "sc-card__body" }, ...children);

export const prompt = (text: Child): VNode => h("p", { class: "sc-card__prompt" }, text);
export const caption = (text: Child): VNode => h("div", { class: "sc-card__caption" }, text);
export const actions = (...children: Child[]): VNode => h("div", { class: "sc-card__actions" }, ...children);
export const footnote = (text: Child, tone?: string): VNode => h("div", { class: `sc-card__footnote${tone ? ` sc-tone--${tone}` : ""}` }, text);

export function button(label: Child, onClick: (() => void) | undefined, variant = "", props: Record<string, unknown> = {}): VNode {
  return h("button", { type: "button", class: variant ? `sc-btn ${variant}` : "sc-btn", onClick, ...props }, label);
}

export const value = (env: Env, v: unknown, format?: Parameters<typeof formatValue>[1]): string => formatValue(v, format, env.format);
export const delta = (env: Env, v: number, format?: Parameters<typeof formatDelta>[1]): string => formatDelta(v, format, env.format);

/** Save `text` as a file from the browser. */
export function download(text: string, filename: string, mimeType = "text/plain"): void {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The copy and download row under a card that holds text worth taking away. */
export const takeAway = view<{ env: Env; text: () => string; filename: string; mimeType?: string }, { copy: "idle" | "copied" | "failed" }>({
  state: () => ({ copy: "idle" }),
  render: ({ env, text, filename, mimeType }, state, api) =>
    h(
      "div",
      { class: "sc-card__actions sc-card__actions--aux" },
      button(
        state.copy === "copied" ? env.labels.copied : state.copy === "failed" ? env.labels.copyFailed : env.labels.copy,
        () => {
          void copyText(text()).then((ok) => {
            state.copy = ok ? "copied" : "failed";
            api.redraw();
            setTimeout(() => {
              state.copy = "idle";
              api.redraw();
            }, 1500);
          });
        },
        `sc-btn--ghost sc-btn--sm${state.copy === "failed" ? " sc-tone--negative" : ""}`,
      ),
      button(env.labels.downloadShort, () => download(text(), filename, mimeType), "sc-btn--ghost sc-btn--sm"),
    ),
});
