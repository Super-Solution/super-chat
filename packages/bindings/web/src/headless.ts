// The thread's state for a screen you draw yourself: each function answers one question (the messages, the card that
// is waiting, the saved conversations) and says when the answer changed. The Vue, Svelte and Solid packages wrap these
// in their own refs, stores and signals, the way `-react` offers hooks.

import type { AgentClient, ThreadState, ToolInvocation } from "@supersolutions/super-chat-client";
import { startVisiblePoll } from "@supersolutions/super-chat-client";
import {
  DEFAULT_ACCEPT,
  applyPick,
  composeParts,
  composerKeyAction,
  enLabels,
  findTrigger,
  hasComposerContent,
  mergeAttachments,
  mergeLabels,
  rankItems,
  readFileAsAttachment,
  screenFiles,
  suggestItems,
  type ComposerAttachment,
  type LabelsOverride,
  type SuggestItem,
  type TriggerState,
} from "@supersolutions/super-chat-ui-core";
import type { Clips } from "./clips.js";
import {
  applyMetaPatch,
  estimateTokens,
  siblingsOf,
  type ActionDefinition,
  type AppStateBinding,
  type Card,
  type CardAction,
  type ContentPart,
  type ContextTrace,
  type Message,
  type PartialToolCall,
  type RunState,
  type Skill,
  type SurfaceActivity,
  type SurfaceCardAnswer,
  type SurfaceSpec,
  type ThreadMeta,
  type ThreadMetaPatch,
  type ToolDefinition,
} from "@supersolutions/super-harness-core";

/** A value that changes. `get` answers the same object until something in it changed. */
export type Readable<T> = {
  get(): T;
  /** Call `listener` after each change; returns the stop. */
  subscribe(listener: () => void): () => void;
};

function from<T>(get: () => T, watch: (changed: () => void) => () => void): Readable<T> {
  return {
    get,
    subscribe(listener) {
      let seen = get();
      return watch(() => {
        const next = get();
        if (Object.is(next, seen)) return;
        seen = next;
        listener();
      });
    },
  };
}

/** Build an answer from parts of the state, and again only when one of them is another value. */
function built<K extends readonly unknown[], T>(keys: () => readonly [...K], make: (...parts: K) => T): () => T {
  let last: { keys: K; value: T } | undefined;
  return () => {
    const next = keys() as unknown as K;
    if (!last || next.length !== last.keys.length || next.some((part, i) => !Object.is(part, last!.keys[i]))) last = { keys: next, value: make(...next) };
    return last.value;
  };
}

const onStore = (client: AgentClient) => (changed: () => void) => client.store.subscribe(changed);

/** Any slice of the thread. Give `equal` when `select` builds a new object each time. */
export function select<T>(client: AgentClient, pick: (state: ThreadState) => T, equal: (a: T, b: T) => boolean = Object.is): Readable<T> {
  let last: { value: T } | undefined;
  return from(() => {
    const next = pick(client.store.get());
    if (!last || !equal(last.value, next)) last = { value: next };
    return last.value;
  }, onStore(client));
}

export type ThreadValue = {
  messages: Message[];
  status: ThreadState["status"];
  error: ThreadState["error"];
  /** A stop was requested; the run has not unwound yet. */
  stopping: boolean;
  isRunning: boolean;
  send: AgentClient["send"];
  regenerate: AgentClient["regenerate"];
  editMessage: AgentClient["editMessage"];
  stop(): void;
  /** Follow a turn that is already running on a server. */
  resume: AgentClient["resume"];
  clear(): void;
};

export function threadState(client: AgentClient): Readable<ThreadValue> {
  const actions = {
    send: client.send.bind(client),
    regenerate: client.regenerate.bind(client),
    editMessage: client.editMessage.bind(client),
    stop: () => client.stop(),
    resume: client.resume.bind(client),
    clear: () => client.clear(),
  };
  return from(
    built(
      () => {
        const s = client.store.get();
        return [s.messages, s.status, s.error, s.stopping ?? false] as const;
      },
      (messages, status, error, stopping) => ({ messages, status, error, stopping, isRunning: status === "running" || status === "awaiting-user", ...actions }),
    ),
    onStore(client),
  );
}

/** The turn in flight. Pass `pick` for one part of it, so a token does not wake you. */
export function runState<T = RunState>(client: AgentClient, pick?: (run: RunState) => T, equal?: (a: T, b: T) => boolean): Readable<T> {
  return select(client, (s) => (pick ? pick(s.run) : (s.run as unknown as T)), equal);
}

/** The words of the turn in flight, told at most once a frame while they stream. */
export function streamingTextState(client: AgentClient): Readable<string> {
  const get = () =>
    client.store
      .get()
      .run.parts.map((p) => (p.type === "text" ? p.text : ""))
      .join("");
  return from(get, (changed) => {
    let frame: number | undefined;
    const drop = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    };
    const stop = client.store.subscribe(() => {
      // The last words are not held back a frame.
      if (client.store.get().status !== "running" || typeof requestAnimationFrame !== "function") {
        drop();
        return changed();
      }
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        changed();
      });
    });
    return () => {
      drop();
      stop();
    };
  });
}

const sameIds = (a: readonly { id: string }[], b: readonly { id: string }[]) => a.length === b.length && a.every((x, i) => x.id === b[i]?.id);

export function cardsState(client: AgentClient): Readable<Card[]> {
  return select(client, (s) => s.cards, sameIds);
}

const NO_PARTIAL_TOOLS: Record<string, PartialToolCall> = {};

/** Tool calls whose arguments are still streaming, by call id. */
export function partialToolsState(client: AgentClient): Readable<Record<string, PartialToolCall>> {
  return select(client, (s) => s.run.partialTools ?? NO_PARTIAL_TOOLS);
}

export type CardActionValue = { pending: Card | undefined; respond(action: Omit<CardAction, "at">): void };

/** The card the run is waiting on, and the answer to it. */
export function cardActionState(client: AgentClient): Readable<CardActionValue> {
  const respond = (action: Omit<CardAction, "at">) => client.respond({ ...action, at: Date.now() });
  let pending: Card | undefined;
  return from(
    built(
      () => {
        const next = client.store.get().run.pendingCard;
        if (next?.id !== pending?.id) pending = next;
        return [pending] as const;
      },
      (card) => ({ pending: card, respond }),
    ),
    onStore(client),
  );
}

export type BranchValue = { index: number; count: number; prev(): void; next(): void };

/** One message's place among its other versions. `count` of 1 means there are none. */
export function branchState(client: AgentClient, messageId: string): Readable<BranchValue> {
  const prev = () => client.switchBranch(messageId, -1);
  const next = () => client.switchBranch(messageId, +1);
  const position = built(
    () => [client.store.get().tree] as const,
    (tree) => {
      const siblings = siblingsOf(tree, messageId);
      return { index: siblings.findIndex((m) => m.id === messageId), count: siblings.length };
    },
  );
  return from(
    built(
      () => [position().index, position().count] as const,
      (index, count) => ({ index, count, prev, next }),
    ),
    onStore(client),
  );
}

export type AttachmentsValue = { attachments: ContentPart[]; attach(part: ContentPart): void; remove(index: number): void; clear(): void };

/** What is staged for the next send. */
export function attachmentsState(client: AgentClient): Readable<AttachmentsValue> {
  const actions = {
    attach: (part: ContentPart) => client.attach(part),
    remove: (index: number) => client.removeAttachment(index),
    clear: () => client.clearAttachments(),
  };
  return from(
    built(
      () => [client.store.get().attachments] as const,
      (attachments) => ({ attachments, ...actions }),
    ),
    onStore(client),
  );
}

export type TemporaryChatValue = { temporary: boolean; persisted: boolean; setTemporary(on: boolean): void };

export function temporaryChatState(client: AgentClient): Readable<TemporaryChatValue> {
  const persisted = Boolean(client.getConfig().temporaryChat?.persist);
  const setTemporary = (on: boolean) => client.setTemporary(on);
  return from(
    built(
      () => [client.store.get().temporary] as const,
      (temporary) => ({ temporary: Boolean(temporary), persisted, setTemporary }),
    ),
    onStore(client),
  );
}

export type SurfaceValue = {
  spec: SurfaceSpec | undefined;
  activity: SurfaceActivity | undefined;
  setData(path: string, value: unknown): boolean;
  press(componentId: string, scope?: { item?: unknown; index?: number }): void;
  answer(componentId: string, answer: Omit<SurfaceCardAnswer, "at">): void;
};

/** One interface the agent composed, and the ways a person changes it. */
export function surfaceState(client: AgentClient, surfaceId: string): Readable<SurfaceValue> {
  const actions = {
    setData: (path: string, value: unknown) => client.setSurfaceData(surfaceId, path, value),
    press: (componentId: string, scope?: { item?: unknown; index?: number }) => void client.dispatchSurfaceAction(surfaceId, componentId, scope),
    answer: (componentId: string, answer: Omit<SurfaceCardAnswer, "at">) => void client.respondToSurfaceCard(surfaceId, componentId, answer),
  };
  return from(
    built(
      () => {
        const s = client.store.get();
        return [s.surfaces[surfaceId], s.surfaceActivity[surfaceId]] as const;
      },
      (spec, activity) => ({ spec, activity, ...actions }),
    ),
    onStore(client),
  );
}

export function surfacesState(client: AgentClient): Readable<SurfaceSpec[]> {
  return from(
    built(
      () => [client.store.get().surfaces] as const,
      (surfaces) => Object.values(surfaces).filter((s) => !s.deleted),
    ),
    onStore(client),
  );
}

/** What went into the last request, and why. */
export function contextTraceState(client: AgentClient): Readable<ContextTrace | undefined> {
  return select(client, (s) => s.run.trace);
}

export type SkillsValue = { skills: Skill[]; matched: string[]; index: string };

/** The registered skills, and the ones the last run loaded. */
export function skillsState(client: AgentClient): Readable<SkillsValue> {
  const registry = client.getConfig().contextBuilder.skillRegistry;
  return from(
    built(
      () => [client.store.get().run.trace?.entries.find((e) => e.id === "skills")?.detail ?? ""] as const,
      (detail) => ({
        skills: registry?.list() ?? [],
        matched: detail === "none matched" ? [] : detail.split(",").map((s) => s.trim().replace(/\(.*\)$/, "")).filter(Boolean),
        index: registry?.manualIndex() ?? "",
      }),
    ),
    onStore(client),
  );
}

export type ToolsValue = { all: ToolDefinition[]; active: string[]; presets: string[]; fromRun: boolean };

/** The registered tools, and the ones the model was given. */
export function toolsState(client: AgentClient): Readable<ToolsValue> {
  const config = client.getConfig();
  let recorded: readonly string[] | undefined;
  return from(
    built(
      () => {
        const names = client.store.get().run.toolNames;
        if (names?.length !== recorded?.length || (names ?? []).some((n, i) => n !== recorded?.[i])) recorded = names;
        return [recorded, config.tools.getVersion()] as const;
      },
      // The registry's version is a key only: it says the lists below may read differently now.
      (names, _version) => ({
        all: config.tools.list(),
        active: config.tools.resolve(names?.length ? { ...config.toolResolution, allow: [...names] } : config.toolResolution).map((t) => t.name),
        presets: [...config.toolResolution.presets],
        fromRun: Boolean(names?.length),
      }),
    ),
    (changed) => {
      // A tool registered late (an MCP import) counts too.
      const stops = [client.store.subscribe(changed), config.tools.subscribe(changed)];
      return () => stops.forEach((stop) => stop());
    },
  );
}

/** Background jobs. Reading them resumes the ones a reload left running. */
export function jobsState(client: AgentClient): Readable<ThreadState["jobs"]> {
  const jobs = select(client, (s) => s.jobs, (a, b) => a.length === b.length && a.every((j, i) => j.status === b[i]?.status));
  let resumed = false;
  return {
    get: jobs.get,
    subscribe(listener) {
      if (!resumed) {
        resumed = true;
        void client.resumeBackgroundJobs();
      }
      return jobs.subscribe(listener);
    },
  };
}

export type ThreadListValue = {
  threads: readonly ThreadMeta[];
  activeId: string;
  running: ReadonlySet<string>;
  refresh(): Promise<void>;
  open(id: string): Promise<boolean>;
  create(): void;
  remove(id: string): Promise<void>;
  rename(id: string, title: string): Promise<void>;
  pin(id: string, pinned: boolean): Promise<void>;
  /** `null` clears the status. */
  setStatus(id: string, status: string | null): Promise<void>;
  markRead(id: string): Promise<void>;
};

/** A list read can finish after a later one: only the newest answer is kept. */
function newestOnly<T>(read: () => Promise<T>): () => Promise<T | undefined> {
  let latest = 0;
  return async () => {
    const mine = ++latest;
    const value = await read();
    return mine === latest ? value : undefined;
  };
}

/** The saved conversations. Needs a `threadStore` on the client; without one the list is empty. */
export function threadListState(client: AgentClient): Readable<ThreadListValue> {
  let threads: readonly ThreadMeta[] = [];
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((listener) => listener());
  const read = newestOnly(async () => (await client.getConfig().threadStore?.list()) ?? []);
  const refresh = async () => {
    const found = await read();
    if (!found) return;
    threads = found;
    tell();
  };
  // A store that fails to list leaves the list as it was.
  const quietly = () => void refresh().catch(() => {});

  /** Show the change now, then let the store say what is true. */
  const change = async (id: string, patch: ThreadMetaPatch) => {
    threads = threads.map((t) => (t.id === id ? applyMetaPatch(t, patch) : t));
    tell();
    try {
      await client.updateThreadMeta(id, patch);
    } finally {
      await refresh().catch(() => {});
    }
  };
  const actions = {
    refresh,
    open: (id: string) => client.openThread(id),
    create: () => client.newThread(),
    remove: async (id: string) => {
      await client.getConfig().threadStore?.remove(id);
      if (id === client.store.get().id) client.newThread();
      await refresh();
    },
    rename: (id: string, title: string) => change(id, { title }),
    pin: (id: string, pinned: boolean) => change(id, { pinnedAt: pinned ? Date.now() : null }),
    setStatus: (id: string, status: string | null) => change(id, { status }),
    markRead: (id: string) => change(id, { readAt: Date.now() }),
  };
  const get = built(
    () => {
      const state = client.store.get();
      return [threads, state.id, state.status === "running"] as const;
    },
    (list, activeId, running) => ({ threads: list, activeId, running: new Set(running ? [activeId] : []), ...actions }),
  );

  let stop: (() => void) | undefined;
  const start = () => {
    let seen = "";
    const stopStore = client.store.subscribe(() => {
      tell();
      const { id, status } = client.store.get();
      // A finished turn is when the client saves; the states on the way there change nothing that was saved.
      if (status === "running" || status === "awaiting-user" || `${id}:${status}` === seen) return;
      seen = `${id}:${status}`;
      quietly();
    });
    const stopPoll = startVisiblePoll({ run: refresh, minGapMs: 10_000 });
    quietly();
    return () => {
      stopStore();
      stopPoll();
    };
  };

  return {
    get,
    subscribe(listener) {
      let seen = get();
      const own = () => {
        const next = get();
        if (next === seen) return;
        seen = next;
        listener();
      };
      listeners.add(own);
      stop ??= start();
      return () => {
        listeners.delete(own);
        if (listeners.size) return;
        stop?.();
        stop = undefined;
      };
    },
  };
}

export type ActionValue<I = Record<string, unknown>> = {
  /** Run it. Resolves with the outcome; never throws for a refusal or a failed tool. */
  run(input: I): Promise<ToolInvocation>;
  state: "idle" | "running" | ToolInvocation["state"];
  /** The last run's output, when it ran. */
  output: unknown;
  /** The last refusal or failure, as a sentence for the person. */
  message: string | undefined;
  /** False while this action or a turn is running, and when no enabled preset grants it. */
  available: boolean;
};

/** An action behind a button of yours. It meets the same gate and approval as when the agent calls it. */
export function actionState<I = Record<string, unknown>>(client: AgentClient, action: Pick<ActionDefinition<I>, "name">, options: { label?: string } = {}): Readable<ActionValue<I>> {
  let last: ToolInvocation | undefined;
  let running = false;
  const listeners = new Set<() => void>();
  const run = async (input: I) => {
    running = true;
    listeners.forEach((listener) => listener());
    try {
      last = await client.invokeTool(action.name, (input ?? {}) as Record<string, unknown>, options.label ? { label: options.label } : {});
      return last;
    } finally {
      running = false;
      listeners.forEach((listener) => listener());
    }
  };
  const get = built(
    () => {
      const { status } = client.store.get();
      const { tools, toolResolution } = client.getConfig();
      const granted = toolResolution.presets.some((p) => tools.namesInPreset(p).includes(action.name)) && !(toolResolution.deny ?? []).includes(action.name);
      return [running, last, granted && status !== "running" && status !== "awaiting-user" && !running] as const;
    },
    (busy, outcome, available): ActionValue<I> => ({ run, state: busy ? "running" : (outcome?.state ?? "idle"), output: outcome?.output, message: outcome?.message, available }),
  );
  return {
    get,
    subscribe(listener) {
      let seen = get();
      const own = () => {
        const next = get();
        if (next === seen) return;
        seen = next;
        listener();
      };
      listeners.add(own);
      const stop = client.store.subscribe(own);
      return () => {
        listeners.delete(own);
        stop();
      };
    },
  };
}

/** A value of your page's that the agent can see. Pass the result to `createAppStateSource()`. */
export function appState<T>(
  id: string,
  read: () => T,
  description: string,
  options: { serialize?: (value: T) => string; when?: (value: T) => boolean } = {},
): AppStateBinding<T> {
  return {
    id,
    description,
    read,
    serialize: options.serialize ?? ((value) => JSON.stringify(value, null, 2)),
    when: options.when ?? (() => true),
  };
}

export type ComposerStateOptions = {
  /** The file picker's `accept` list, and the rule a dropped or pasted file is held to. */
  accept?: string;
  maxFileBytes?: number;
  maxInputTokens?: number;
  /** Upload a picked file yourself and stage it with `client.attach(…)`, instead of sending it inline. */
  onAttachFile?: (file: File) => void | Promise<void>;
  /** The `/` skill and `@` tool menu. Default true. */
  suggest?: boolean;
  /** Passages waiting to go with the next message (`createClips()`). */
  clips?: Clips;
  labels?: LabelsOverride;
};

export type ComposerValue = {
  value: string;
  /** `caret` is where the cursor is, for the `/` and `@` menu. Default: the end. */
  setValue(value: string, caret?: number): void;
  attachments: ComposerAttachment[];
  addFiles(files: FileList | File[]): Promise<void>;
  removeAttachment(index: number): void;
  /** Why the last files that were not attached were refused. */
  rejected: string[];
  accept: string;
  /** Estimated tokens in `value`. */
  tokens: number;
  overLimit: boolean;
  canSend: boolean;
  running: boolean;
  stopping: boolean;
  /** Send what is in the composer, if `canSend`. */
  submit(): void;
  stop(): void;
  /** What the open `/` or `@` offers; empty when none is open. */
  suggestions: SuggestItem[];
  activeIndex: number;
  /** Take an offered item. Answers where the cursor belongs afterwards. */
  pick(item: SuggestItem): number | undefined;
  /** Give every key press of your field to this; it sends, stops and drives the menu, and answers whether it did. */
  keyDown(event: Pick<KeyboardEvent, "key" | "shiftKey" | "keyCode" | "isComposing" | "preventDefault">): boolean;
};

/** A composer's rules for a field you draw yourself: what can be sent, what a key does, which files are taken. */
export function composerState(client: AgentClient, options: ComposerStateOptions = {}): Readable<ComposerValue> {
  const labels = mergeLabels(enLabels, options.labels ?? {});
  const accept = options.accept ?? DEFAULT_ACCEPT;
  let value = "";
  let files: ComposerAttachment[] = [];
  let rejected: string[] = [];
  let trigger: TriggerState = null;
  let active = 0;
  let version = 0;
  const listeners = new Set<() => void>();
  const changed = () => {
    version += 1;
    listeners.forEach((listener) => listener());
  };

  const staged = (): ComposerAttachment[] =>
    options.onAttachFile
      ? client.store.get().attachments.map((part, i) => ({ id: `staged:${i}`, name: (part as { filename?: string }).filename ?? part.type, size: 0, part }))
      : files;
  const offered = (): SuggestItem[] => {
    if (!trigger || options.suggest === false) return [];
    const config = client.getConfig();
    const items = suggestItems(config.contextBuilder.skillRegistry?.list() ?? [], config.tools?.list() ?? []);
    return rankItems(items[trigger.trigger as "/" | "@"] ?? [], trigger.query);
  };
  const sendable = () =>
    !client.isRunning &&
    hasComposerContent(value, staged().length, options.clips?.get().length ?? 0) &&
    (options.maxInputTokens == null || estimateTokens(value) <= options.maxInputTokens);

  const setValue = (next: string, caret = next.length) => {
    value = next;
    const open = findTrigger(next, caret, ["/", "@"]);
    if (open?.query !== trigger?.query) active = 0;
    trigger = open;
    changed();
  };
  const submit = () => {
    if (!sendable()) return;
    const parts = composeParts(value.trim(), files, Boolean(options.onAttachFile));
    value = "";
    files = [];
    rejected = [];
    trigger = null;
    const clips = options.clips?.take() ?? [];
    void client.send(parts, clips.length ? { clips } : undefined);
    changed();
  };
  const pick = (item: SuggestItem) => {
    if (!trigger) return;
    const next = applyPick(value, trigger, trigger.start + trigger.trigger.length + trigger.query.length, item.id);
    value = next.text;
    trigger = null;
    changed();
    return next.caret;
  };
  const addFiles = async (given: FileList | File[]) => {
    const { accepted, refusals } = screenFiles(given, accept, options.maxFileBytes, labels);
    rejected = refusals;
    changed();
    const refuse = (name: string) => {
      rejected = [...rejected, labels.fileNotAccepted(name)];
      changed();
    };
    if (options.onAttachFile) {
      for (const file of accepted) {
        try {
          await options.onAttachFile(file);
        } catch {
          refuse(file.name);
        }
      }
      return;
    }
    const settled = await Promise.allSettled(accepted.map((file) => readFileAsAttachment(file)));
    const read: ComposerAttachment[] = [];
    settled.forEach((result, i) => {
      if (result.status === "fulfilled") read.push(result.value);
      else refuse(accepted[i]!.name);
    });
    files = mergeAttachments(files, read);
    changed();
  };
  const removeAttachment = (index: number) => {
    if (options.onAttachFile) return client.removeAttachment(index);
    files = files.filter((_, i) => i !== index);
    changed();
  };
  const keyDown: ComposerValue["keyDown"] = (event) => {
    const items = offered();
    const action = composerKeyAction(
      { key: event.key, shiftKey: event.shiftKey, keyCode: event.keyCode, isComposing: event.isComposing },
      { menuOpen: items.length > 0, menuLength: items.length, activeIndex: active, running: client.isRunning, empty: !value },
    );
    if (!action) return false;
    if (action.type === "recall") {
      const last = [...client.store.get().messages].reverse().find((m) => m.role === "user");
      const text = last?.parts.find((p) => p.type === "text");
      if (text?.type !== "text" || !text.text) return false;
      setValue(text.text);
    } else if (action.type === "submit") submit();
    else if (action.type === "stop") client.stop();
    else if (action.type === "menu-move") {
      active = action.index;
      changed();
    } else if (action.type === "menu-close") {
      trigger = null;
      changed();
    } else if (action.type === "menu-pick") {
      const item = items[action.index];
      if (item) pick(item);
    } else return false;
    event.preventDefault();
    return true;
  };

  const get = built(
    () => {
      const state = client.store.get();
      const running = state.status === "running" || state.status === "awaiting-user";
      return [version, running, state.stopping ?? false, state.attachments, options.clips?.get()] as const;
    },
    // Read `version` and the rest as keys: the answer is rebuilt from what is there now.
    (_version, running, stopping, _staged, _clips): ComposerValue => {
      const suggestions = offered();
      const tokens = value ? estimateTokens(value) : 0;
      return {
        value,
        setValue,
        attachments: staged(),
        addFiles,
        removeAttachment,
        rejected,
        accept,
        tokens,
        overLimit: options.maxInputTokens != null && tokens > options.maxInputTokens,
        canSend: sendable(),
        running,
        stopping,
        submit,
        stop: () => client.stop(),
        suggestions,
        activeIndex: active < suggestions.length ? active : 0,
        pick,
        keyDown,
      };
    },
  );

  return {
    get,
    subscribe(listener) {
      let seen = get();
      const own = () => {
        const next = get();
        if (next === seen) return;
        seen = next;
        listener();
      };
      listeners.add(own);
      const stops = [client.store.subscribe(own), options.clips?.subscribe(own)];
      return () => {
        listeners.delete(own);
        stops.forEach((stop) => stop?.());
      };
    },
  };
}
