// `<super-chat>`: the Super Chat thread and composer as a web component, for hosts that are not React.
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AgentClient } from "@supersolutions/super-chat-client";
import type { CardRefHost } from "@supersolutions/super-chat-core";
import type { CardRendererMap, LabelsOverride } from "@supersolutions/super-chat-ui";
import { View, type SuperChatWelcome } from "./view.js";

export type { SuperChatWelcome } from "./view.js";

export interface SuperChatElement extends HTMLElement {
  /** The agent this element talks to. Set it as a property; nothing is drawn until it is set. */
  client: AgentClient | undefined;
  /** Card views, for example `{ ...BUILTIN_RENDERERS, ...pluginRenderers(plugins) }`. Default: the built-in cards. */
  renderers: CardRendererMap | undefined;
  /** Makes `[words](ref:card?…)` links point at their card, for example `pluginCardRefHost`. */
  cardRefHost: CardRefHost | undefined;
  /** What the empty conversation shows. */
  welcome: SuperChatWelcome | undefined;
  /** UI strings, any subset, for example `zhTW`. */
  labels: LabelsOverride | undefined;
  /** Starts an empty conversation. The saved ones are kept. */
  newChat(): void;
}

declare global {
  interface HTMLElementTagNameMap {
    "super-chat": SuperChatElement;
  }
}

const PROPERTIES = ["client", "renderers", "cardRefHost", "welcome", "labels"] as const;

const NO_CLIENT =
  "super-chat: `client` must be an AgentClient. Set it as a property, not an attribute: element.client = new AgentClient({ … }).";

/**
 * Registers the custom element and returns its class. Safe to call more than
 * once with the same tag. Light DOM on purpose: import
 * `@supersolutions/super-chat-element/styles.css` once on the page, and the
 * page's `--sc-*` tokens style the conversation.
 *
 * Attributes: `placeholder` (composer text), `resume` (reopen the conversation
 * saved last; needs a `threadStore` on the client).
 * Properties: `client`, `renderers`, `cardRefHost`, `welcome`, `labels`.
 * Method: `newChat()`. To follow the conversation, subscribe to `client.store`.
 */
export function defineSuperChat(options: { tag?: string; registry?: CustomElementRegistry; base?: typeof HTMLElement } = {}): CustomElementConstructor {
  const tag = options.tag ?? "super-chat";
  const registry = options.registry ?? globalThis.customElements;
  const Base = options.base ?? globalThis.HTMLElement;
  if (!registry || !Base) throw new TypeError("defineSuperChat needs a DOM with custom elements. Call it in the browser.");
  const existing = registry.get(tag);
  if (existing) return existing;

  class Element extends Base implements SuperChatElement {
    static observedAttributes = ["placeholder", "resume"];
    #client: AgentClient | undefined;
    #renderers: CardRendererMap | undefined;
    #cardRefHost: CardRefHost | undefined;
    #welcome: SuperChatWelcome | undefined;
    #labels: LabelsOverride | undefined;
    #root: Root | null = null;

    get client() { return this.#client; }
    set client(value: AgentClient | undefined) {
      if (value !== undefined && value !== null && typeof value.send !== "function") throw new TypeError(NO_CLIENT);
      this.#client = value ?? undefined;
      this.#render();
    }
    get renderers() { return this.#renderers; }
    set renderers(value: CardRendererMap | undefined) { this.#renderers = value; this.#render(); }
    get cardRefHost() { return this.#cardRefHost; }
    set cardRefHost(value: CardRefHost | undefined) { this.#cardRefHost = value; this.#render(); }
    get welcome() { return this.#welcome; }
    set welcome(value: SuperChatWelcome | undefined) { this.#welcome = value; this.#render(); }
    get labels() { return this.#labels; }
    set labels(value: LabelsOverride | undefined) { this.#labels = value; this.#render(); }

    newChat(): void {
      this.#client?.newThread();
    }

    connectedCallback(): void {
      // A framework may set properties before the tag is defined. Those sit on the
      // instance and hide the accessors, so hand them to the accessors now.
      const own = this as unknown as Record<string, unknown>;
      for (const name of PROPERTIES) {
        if (!Object.prototype.hasOwnProperty.call(this, name)) continue;
        const value = own[name];
        delete own[name];
        own[name] = value;
      }
      this.#render();
    }

    disconnectedCallback(): void {
      // Moving an element disconnects and reconnects it in the same task: keep the
      // conversation on screen then, and unmount only when it has really gone.
      queueMicrotask(() => {
        if (this.isConnected) return;
        this.#root?.unmount();
        this.#root = null;
      });
    }

    attributeChangedCallback(): void {
      this.#render();
    }

    #render(): void {
      if (!this.isConnected || !this.#client) return;
      this.#root ??= createRoot(this);
      this.#root.render(
        createElement(View, {
          client: this.#client,
          renderers: this.#renderers,
          cardRefHost: this.#cardRefHost,
          welcome: this.#welcome,
          labels: this.#labels,
          placeholder: this.getAttribute("placeholder") ?? undefined,
          resume: this.hasAttribute("resume"),
        }),
      );
    }
  }

  registry.define(tag, Element);
  return Element;
}
