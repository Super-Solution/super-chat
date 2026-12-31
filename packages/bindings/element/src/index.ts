// `<super-chat>`: the Super Chat thread and composer as a web component. No UI framework inside.
import type { AgentClient } from "@supersolutions/super-chat-client";
import type { CardRefHost, CardRegistry } from "@supersolutions/super-chat-core";
import { mountSuperChat, type CardMount, type LabelsOverride, type SuperChatHandle, type SuperChatOptions, type Welcome } from "@supersolutions/super-chat-web";

export type SuperChatWelcome = Welcome;

export interface SuperChatElement extends HTMLElement {
  /** The agent this element talks to. Set it as a property; nothing is drawn until it is set. */
  client: AgentClient | undefined;
  /** Custom card kinds, by kind: a plugin's `mounts`, or your own `CardMount`. Built-in cards need nothing here. */
  renderers: Record<string, CardMount> | undefined;
  /** Card kinds and their validators, when the agent can produce cards of your own. */
  registry: CardRegistry | undefined;
  /** Makes `[words](ref:card?…)` links point at their card, for cards the built-in ones do not answer for. */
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

const PROPERTIES = ["client", "renderers", "registry", "cardRefHost", "welcome", "labels"] as const;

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
 * Properties: `client`, `renderers`, `registry`, `cardRefHost`, `welcome`, `labels`.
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
    #values: Partial<Pick<SuperChatElement, (typeof PROPERTIES)[number]>> = {};
    #chat: SuperChatHandle | undefined;

    get client() { return this.#values.client; }
    set client(value: AgentClient | undefined) {
      if (value !== undefined && value !== null && typeof value.send !== "function") throw new TypeError(NO_CLIENT);
      this.#set("client", value ?? undefined);
    }
    get renderers() { return this.#values.renderers; }
    set renderers(value: Record<string, CardMount> | undefined) { this.#set("renderers", value); }
    // Not `registry` alone: that name is the element registry above.
    get registry() { return this.#values.registry; }
    set registry(value: CardRegistry | undefined) { this.#set("registry", value); }
    get cardRefHost() { return this.#values.cardRefHost; }
    set cardRefHost(value: CardRefHost | undefined) { this.#set("cardRefHost", value); }
    get welcome() { return this.#values.welcome; }
    set welcome(value: SuperChatWelcome | undefined) { this.#set("welcome", value); }
    get labels() { return this.#values.labels; }
    set labels(value: LabelsOverride | undefined) { this.#set("labels", value); }

    newChat(): void {
      this.client?.newThread();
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
      // conversation on screen then, and take it down only when it has really gone.
      queueMicrotask(() => {
        if (this.isConnected) return;
        this.#chat?.destroy();
        this.#chat = undefined;
      });
    }

    attributeChangedCallback(): void {
      this.#render();
    }

    #set<K extends (typeof PROPERTIES)[number]>(name: K, value: SuperChatElement[K]): void {
      this.#values[name] = value;
      this.#render();
    }

    #render(): void {
      const { client } = this.#values;
      if (!this.isConnected) return;
      if (!client) {
        this.#chat?.destroy();
        this.#chat = undefined;
        return;
      }
      const options: SuperChatOptions = {
        ...this.#values,
        client,
        placeholder: this.getAttribute("placeholder") ?? undefined,
        resume: this.hasAttribute("resume"),
      };
      if (this.#chat) this.#chat.update(options);
      else this.#chat = mountSuperChat(this, options);
    }
  }

  registry.define(tag, Element);
  return Element;
}
