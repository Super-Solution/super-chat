// Super Chat as web components: `<super-chat>` and its companions. No UI framework inside.
import type { AgentClient } from "@supersolutions/super-chat-client";
import type { CardRefHost, CardRegistry } from "@supersolutions/super-harness-core";
import {
  mountCard,
  mountCardCatalog,
  mountChatPanel,
  mountContextInspector,
  mountMemoryPanel,
  mountSideChat,
  mountSuperChat,
  mountThreadList,
  type CardMount,
  type MountCardOptions,
  type MountCardCatalogOptions,
  type LabelsOverride,
  type MountChatPanelOptions,
  type MountContextInspectorOptions,
  type MountHandle,
  type MountMemoryPanelOptions,
  type MountSideChatOptions,
  type MountThreadListOptions,
  type SuperChatHandle,
  type SuperChatOptions,
  type Welcome,
} from "@supersolutions/super-chat-web";

export { createChatPanel, createSideChat, createClips, createMemoryManager, createThreadStatuses, zhTW, enLabels, catalogLabelsZhTW } from "@supersolutions/super-chat-web";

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
  /** Every other option of the chat, for example `models`, `toolToggles`, `onFeedback` or `sideChat`. */
  options: Partial<SuperChatOptions> | undefined;
  /** Starts an empty conversation. The saved ones are kept. */
  newChat(): void;
}

declare global {
  interface HTMLElementTagNameMap {
    "super-chat": SuperChatElement;
  }
}

const PROPERTIES = ["client", "renderers", "registry", "cardRefHost", "welcome", "labels", "options"] as const;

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
 * Properties: `client`, `renderers`, `registry`, `cardRefHost`, `welcome`, `labels`, `options`.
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

    get options() { return this.#values.options; }
    set options(value: Partial<SuperChatOptions> | undefined) { this.#set("options", value); }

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
      const { options: more, ...own } = this.#values;
      const set = Object.fromEntries(Object.entries(own).filter(([, value]) => value !== undefined));
      const options: SuperChatOptions = {
        ...more,
        ...set,
        client,
        placeholder: this.getAttribute("placeholder") ?? more?.placeholder,
        resume: this.hasAttribute("resume") || Boolean(more?.resume),
      };
      if (this.#chat) this.#chat.update(options);
      else this.#chat = mountSuperChat(this, options);
    }
  }

  registry.define(tag, Element);
  return Element;
}

/** A companion element: set `options` and it draws; unset it and it is taken down. */
export interface SuperMountElement<O> extends HTMLElement {
  options: O | undefined;
}

declare global {
  interface HTMLElementTagNameMap {
    "super-thread-list": SuperMountElement<MountThreadListOptions>;
    "super-memory-panel": SuperMountElement<MountMemoryPanelOptions>;
    "super-context-inspector": SuperMountElement<MountContextInspectorOptions>;
    "super-chat-panel": SuperMountElement<MountChatPanelOptions>;
    "super-side-chat": SuperMountElement<MountSideChatOptions>;
    "super-card": SuperMountElement<MountCardOptions>;
    "super-card-catalog": SuperMountElement<MountCardCatalogOptions>;
  }
}

type DefineOptions = { tag?: string; registry?: CustomElementRegistry; base?: typeof HTMLElement };

function defineMount<O extends object>(name: string, mount: (element: HTMLElement, options: O) => MountHandle<O>, given: DefineOptions): CustomElementConstructor {
  const tag = given.tag ?? name;
  const registry = given.registry ?? globalThis.customElements;
  const Base = given.base ?? globalThis.HTMLElement;
  if (!registry || !Base) throw new TypeError(`<${name}> needs a DOM with custom elements. Define it in the browser.`);
  const existing = registry.get(tag);
  if (existing) return existing;

  class Element extends Base implements SuperMountElement<O> {
    #options: O | undefined;
    #handle: MountHandle<O> | undefined;

    get options() { return this.#options; }
    set options(value: O | undefined) {
      this.#options = value;
      this.#render();
    }

    connectedCallback(): void {
      // Set before the tag was defined, it sits on the instance and hides the accessor.
      if (Object.prototype.hasOwnProperty.call(this, "options")) {
        const own = this as unknown as { options?: O };
        const value = own.options;
        delete own.options;
        own.options = value;
      }
      this.#render();
    }

    disconnectedCallback(): void {
      // Moved, not removed: it is connected again in the same task.
      queueMicrotask(() => {
        if (!this.isConnected) this.#drop();
      });
    }

    #drop(): void {
      this.#handle?.destroy();
      this.#handle = undefined;
    }

    #render(): void {
      if (!this.isConnected) return;
      if (!this.#options) return this.#drop();
      if (this.#handle) this.#handle.update(this.#options);
      else this.#handle = mount(this, this.#options);
    }
  }

  registry.define(tag, Element);
  return Element;
}

/** `<super-thread-list>`: the saved conversations. */
export const defineSuperThreadList = (options: DefineOptions = {}) => defineMount("super-thread-list", mountThreadList, options);
/** `<super-memory-panel>`: what the agent remembers. */
export const defineSuperMemoryPanel = (options: DefineOptions = {}) => defineMount("super-memory-panel", mountMemoryPanel, options);
/** `<super-context-inspector>`: what went into the last request. */
export const defineSuperContextInspector = (options: DefineOptions = {}) => defineMount("super-context-inspector", mountContextInspector, options);
/** `<super-chat-panel>`: cards held beside the conversation. */
export const defineSuperChatPanel = (options: DefineOptions = {}) => defineMount("super-chat-panel", mountChatPanel, options);
/** `<super-side-chat>`: a second conversation about a piece of the first. */
export const defineSuperSideChat = (options: DefineOptions = {}) => defineMount("super-side-chat", mountSideChat, options);

/** `<super-card>`: one card with no conversation around it. */
export const defineSuperCard = (options: DefineOptions = {}) => defineMount("super-card", mountCard, options);
/** `<super-card-catalog>`: every card kind, drawn from your samples. */
export const defineSuperCardCatalog = (options: DefineOptions = {}) => defineMount("super-card-catalog", mountCardCatalog, options);

/** Registers `<super-chat>` and every companion under its own name. */
export function defineSuperElements(): void {
  defineSuperChat();
  defineSuperThreadList();
  defineSuperMemoryPanel();
  defineSuperContextInspector();
  defineSuperChatPanel();
  defineSuperSideChat();
  defineSuperCard();
  defineSuperCardCatalog();
}
