// Super Chat for Vue. The conversation is drawn by super-chat-web; your own cards are Vue components.

import {
  defineComponent,
  getCurrentInstance,
  h,
  onBeforeUnmount,
  onMounted,
  onScopeDispose,
  render,
  shallowRef,
  toRaw,
  useTemplateRef,
  watch,
  type AppContext,
  type Component,
  type PropType,
  type ShallowRef,
} from "vue";
import type { AgentClient, ThreadState } from "@supersolutions/super-chat-client";
import type { CardRefHost, CardRegistry } from "@supersolutions/super-chat-core";
import {
  mountSuperChat,
  type CardMount,
  type LabelsOverride,
  type MessageFeedback,
  type SuperChatHandle,
  type SuperChatOptions,
  type Welcome,
} from "@supersolutions/super-chat-web";

export { zhTW, enLabels } from "@supersolutions/super-chat-web";
export type { CardMount, LabelsOverride, MessageFeedback, Welcome } from "@supersolutions/super-chat-web";

type Mounted = Parameters<CardMount>;

/** What a card component of yours receives as props. */
export type CardComponentProps<Spec = unknown> = {
  spec: Spec;
  /** Present while the card waits for the person: report what they chose. */
  respond?: Mounted[2]["respond"];
  /** The spec is still streaming in. */
  partial: boolean;
  theme: "light" | "dark";
};

/** A Vue component as a card. `appContext` hands it your app's plugins and global components. */
export function vueCard(component: Component, appContext?: AppContext): CardMount {
  return (container, spec, context) => {
    const draw = (next: unknown, { respond, partial, theme }: Mounted[2]) => {
      const node = h(component, { spec: next, respond, partial: partial ?? false, theme });
      if (appContext) node.appContext = appContext;
      render(node, container);
    };
    draw(spec, context);
    return { update: draw, destroy: () => render(null, container) };
  };
}

/** A slice of the agent's state as a ref, for your own bar, counter or "New chat" button. */
export function useAgentState<T>(client: AgentClient, select: (state: ThreadState) => T): Readonly<ShallowRef<T>> {
  const value = shallowRef(select(client.store.get()));
  const stop = client.store.subscribe(() => (value.value = select(client.store.get())));
  onScopeDispose(stop);
  return value;
}

const optional = <T>() => ({ type: null as unknown as PropType<T>, default: undefined });

export const SuperChat = defineComponent({
  name: "SuperChat",
  props: {
    client: { type: Object as PropType<AgentClient>, required: true },
    /** Your own cards: one Vue component per card kind. */
    cards: optional<Record<string, Component>>(),
    /** Cards that are not Vue components, for example a plugin's `mounts`. */
    renderers: optional<Record<string, CardMount>>(),
    registry: optional<CardRegistry>(),
    cardRefHost: optional<CardRefHost>(),
    welcome: optional<Welcome>(),
    labels: optional<LabelsOverride>(),
    placeholder: optional<string>(),
    accept: optional<string>(),
    maxFileBytes: optional<number>(),
    maxInputTokens: optional<number>(),
    resume: { type: Boolean, default: false },
    markdown: optional<SuperChatOptions["markdown"]>(),
    format: optional<SuperChatOptions["format"]>(),
    formatError: optional<(error: unknown) => string>(),
    onFeedback: optional<SuperChatOptions["onFeedback"]>(),
    onAttachFile: optional<(file: File) => void | Promise<void>>(),
  },
  setup(props) {
    const host = useTemplateRef<HTMLElement>("host");
    const appContext = getCurrentInstance()?.appContext;
    let chat: SuperChatHandle | undefined;
    // One wrapper per component, so a card keeps its element while other props change.
    const wrapped = new Map<Component, CardMount>();

    const options = (): SuperChatOptions => {
      const { cards, renderers, client, registry, ...rest } = props;
      const own: Record<string, CardMount> = {};
      for (const [kind, component] of Object.entries(toRaw(cards) ?? {})) {
        const raw = toRaw(component);
        let mount = wrapped.get(raw);
        if (!mount) wrapped.set(raw, (mount = vueCard(raw, appContext)));
        own[kind] = mount;
      }
      return { ...rest, client: toRaw(client), registry: registry && toRaw(registry), renderers: { ...toRaw(renderers), ...own } };
    };

    onMounted(() => {
      chat = mountSuperChat(host.value!, options());
    });
    watch(
      () => Object.values(props),
      () => chat?.update(options()),
    );
    onBeforeUnmount(() => chat?.destroy());

    return () => h("div", { ref: "host", class: "sc-chat-host" });
  },
});
