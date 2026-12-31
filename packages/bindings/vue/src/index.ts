// Super Chat for Vue. The screens are drawn by super-chat-web; your own cards are Vue components.

import {
  camelize,
  defineComponent,
  getCurrentInstance,
  h,
  onBeforeUnmount,
  onMounted,
  onScopeDispose,
  onUpdated,
  render,
  shallowRef,
  toRaw,
  useTemplateRef,
  type AppContext,
  type Component,
  type DefineSetupFnComponent,
  type ShallowRef,
} from "vue";
import type { AgentClient, ThreadState } from "@supersolutions/super-chat-client";
import {
  mountCard,
  mountCardCatalog,
  mountRollingCount,
  mountChatPanel,
  mountCodeBlock,
  mountContextInspector,
  mountMemoryPanel,
  mountOrb,
  mountPlanProgress,
  mountSideChat,
  mountStreamingText,
  mountSuperChat,
  mountSurface,
  mountThinking,
  mountThreadList,
  mountToasts,
  mountTodoList,
  snapshot,
  type CardMount,
  type MountHandle,
} from "@supersolutions/super-chat-web";

export { catalogLabelsZhTW, zhTW, enLabels, createChatPanel, createSideChat, createToasts, createClips, createMemoryManager, createThreadStatuses } from "@supersolutions/super-chat-web";
export type {
  CardMount, ChatPanel as ChatPanelController, SideChat as SideChatController, Toasts as ToastController, Clips, ClipSource,
  LabelsOverride, MessageFeedback, Welcome, Suggestion, MessageAction, ToolToggle, FeedbackFormConfig, SurfaceOptions,
  SurfacePart, TodoItem, PlanStep, MountCardOptions, MountCardCatalogOptions, CardCatalogLabels,
} from "@supersolutions/super-chat-web";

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

/** Options that are on when written without a value: `<PlanProgress static />`. */
const FLAGS = new Set([
  "resume", "richInput", "temporaryChat", "suggest", "selectionActions", "selectionClips", "cardSources", "header", "resizable",
  "sheet", "offlineBanner", "answered", "partial", "showSpec", "replay", "search", "statusFilter", "defaultCollapsed", "static", "streaming", "pill", "lineNumbers",
]);
const ON_ELEMENT = /^(class|style|id|data-.*|aria-.*)$/;

type Cards = {
  /** Your own cards: one Vue component per card kind. */
  cards?: Record<string, Component>;
  /** Cards that are not Vue components, for example a plugin's `mounts`. */
  renderers?: Record<string, CardMount>;
};

/** One mount of super-chat-web as a component: what you pass is its options, and `@open` is `onOpen`. */
function component<O extends object>(name: string, mountWith: (element: HTMLElement, options: O) => MountHandle<O>, host?: string) {
  return defineComponent({
    name,
    inheritAttrs: false,
    setup(_, { attrs }) {
      const root = useTemplateRef<HTMLElement>("host");
      const appContext = getCurrentInstance()?.appContext;
      let handle: MountHandle<O> | undefined;
      let latest: Record<string, unknown> = {};
      // One wrapper per component, so a card keeps its element while other options change.
      const wrapped = new Map<Component, CardMount>();

      const read = () => {
        const options: Record<string, unknown> = {};
        const element: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(attrs)) {
          if (ON_ELEMENT.test(key)) element[key] = value;
          else {
            const option = camelize(key);
            options[option] = value === "" && FLAGS.has(option) ? true : Array.isArray(value) ? snapshot(value) : toRaw(value);
          }
        }
        const { cards, ...rest } = options as Cards & Record<string, unknown>;
        if (cards) {
          const own: Record<string, CardMount> = {};
          for (const [kind, card] of Object.entries(cards)) {
            const raw = toRaw(card);
            let mount = wrapped.get(raw);
            if (!mount) wrapped.set(raw, (mount = vueCard(raw, appContext)));
            own[kind] = mount;
          }
          rest.renderers = { ...rest.renderers, ...own };
        }
        latest = rest;
        return element;
      };

      onMounted(() => {
        handle = mountWith(root.value!, latest as O);
      });
      // Reading the options while rendering is what makes a change to them render, and so update, again.
      onUpdated(() => handle?.update(latest as Partial<O>));
      onBeforeUnmount(() => handle?.destroy());

      return () => {
        const element = read();
        return h("div", { ...element, ref: "host", class: [host, element["class"]] });
      };
    },
  }) as unknown as DefineSetupFnComponent<O & Cards>;
}

const FILL = "sc-chat-host";

export const SuperChat = /* @__PURE__ */ component("SuperChat", mountSuperChat, FILL);
export const ThreadList = /* @__PURE__ */ component("ThreadList", mountThreadList, FILL);
export const MemoryPanel = /* @__PURE__ */ component("MemoryPanel", mountMemoryPanel, FILL);
export const ContextInspector = /* @__PURE__ */ component("ContextInspector", mountContextInspector, FILL);
export const ChatPanel = /* @__PURE__ */ component("ChatPanel", mountChatPanel, FILL);
export const SideChat = /* @__PURE__ */ component("SideChat", mountSideChat, FILL);
export const Surface = /* @__PURE__ */ component("Surface", mountSurface);
export const Toasts = /* @__PURE__ */ component("Toasts", mountToasts);
export const Orb = /* @__PURE__ */ component("Orb", mountOrb);
export const Thinking = /* @__PURE__ */ component("Thinking", mountThinking);
export const TodoList = /* @__PURE__ */ component("TodoList", mountTodoList);
export const PlanProgress = /* @__PURE__ */ component("PlanProgress", mountPlanProgress);
export const StreamingText = /* @__PURE__ */ component("StreamingText", mountStreamingText);
export const CodeBlock = /* @__PURE__ */ component("CodeBlock", mountCodeBlock);
/** One card with no conversation around it. */
export const Card = /* @__PURE__ */ component("Card", mountCard);
/** Every card kind, drawn from your samples: a docs page. */
export const CardCatalog = /* @__PURE__ */ component("CardCatalog", mountCardCatalog);
export const RollingCount = /* @__PURE__ */ component("RollingCount", mountRollingCount);

export * from "./composables.js";
