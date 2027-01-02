// One agent per product experience (Counsel, Milo, SupWallet).
//
// Each is assembled from the same parts as the /run agent: a real
// AgentClient, the real OpenAI Responses adapter, the real runtime, a
// ContextBuilder with skills and sources, a ToolRegistry, a CardRegistry. Only
// the network is replaced, by the scripted transport, which is what lets the
// experiences run with no key. What a page shows (stages, findings, cards,
// tokens, timing) is read back from the run's events and metering records,
// never written into the page.

import { AgentClient } from "@supersolutions/super-chat-client";
import {
  BUILTIN_CARDS,
  CardRegistry,
  ContextBuilder,
  SkillRegistry,
  ToolRegistry,
  createBuiltinTools,
  createOpenAIProvider,
  type CardKindDefinition,
  type ContextSource,
  type MeteringRecord,
  type Skill,
  type ThreadStore,
  type ToolDefinition,
} from "@supersolutions/super-harness-core";
import { createDemoTransport, type DemoScript, type DemoStep } from "../demo-transport";

export type ExperienceId = "legal" | "companion" | "defi";

/**
 * The provider id the scripted transport runs under. Its own id, as on /run, so a
 * file or response id minted here is never replayed against a real vendor.
 */
export const EXPERIENCE_PROVIDER_ID = "demo";
export const EXPERIENCE_PROVIDER_LABEL = "Scripted transport · OpenAI Responses adapter";

/**
 * The model names the picker offers. The scripted transport answers whichever
 * is chosen: it is passed through the adapter into the request and comes back
 * on the metering record, which is what the Inspect drawer reads.
 */
export const EXPERIENCE_MODELS = ["gpt-5.2", "gpt-5.2-mini", "gpt-4.1-mini"] as const;

/** The metering records a client has produced, as a small external store a page can subscribe to. */
export type MeterLog = {
  record(record: MeteringRecord): void;
  list(): readonly MeteringRecord[];
  subscribe(listener: () => void): () => void;
};

export function createMeterLog(limit = 200): MeterLog {
  let records: readonly MeteringRecord[] = [];
  const listeners = new Set<() => void>();
  return {
    record(record) {
      // A replaced array, so a subscriber's snapshot comparison sees the change.
      records = [...records, record].slice(-limit);
      for (const listener of listeners) listener();
    },
    list: () => records,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type ExperienceAgentOptions = {
  experience: ExperienceId;
  identity: string;
  skill: Skill;
  /** The experience's own tools. Registered under the experience's preset, with the built-ins. */
  tools: readonly ToolDefinition[];
  /** Card kinds beyond the built-ins, each made with `defineCardKind`. */
  cardKinds?: readonly CardKindDefinition[];
  scripts: DemoScript[];
  fallback: DemoStep[];
  sources?: ContextSource[];
  threadStore?: ThreadStore;
  model?: string;
  /** Transport pacing. Tests pass 0 to run a script without waiting. */
  latencyMs?: number;
  argPaceMs?: number;
};

export type ExperienceAgent = {
  client: AgentClient;
  cards: CardRegistry;
  meter: MeterLog;
  /** Model calls the scripted transport answered: one per provider step. */
  modelCalls(): number;
};

export function createExperienceAgent(opts: ExperienceAgentOptions): ExperienceAgent {
  const cards = new CardRegistry([...BUILTIN_CARDS, ...(opts.cardKinds ?? [])]);
  const skills = new SkillRegistry([opts.skill]);
  const preset = opts.experience;
  const tools = new ToolRegistry();
  tools.registerAll(createBuiltinTools({ cards, skills }), [preset]);
  tools.registerAll(opts.tools, [preset]);

  let calls = 0;
  const transport = createDemoTransport({
    latencyMs: opts.latencyMs ?? 360,
    argPaceMs: opts.argPaceMs ?? 8,
    scripts: opts.scripts,
    fallback: opts.fallback,
    onModelCall: () => {
      calls += 1;
    },
  });
  const meter = createMeterLog();

  const client = new AgentClient({
    provider: createOpenAIProvider({ transport, dialect: "responses", id: EXPERIENCE_PROVIDER_ID }),
    model: opts.model ?? EXPERIENCE_MODELS[0],
    contextBuilder: new ContextBuilder({
      skills,
      contextWindow: 128_000,
      maxOutputTokens: 4_000,
      keepRecent: 8,
      sources: opts.sources ?? [],
      identity: opts.identity,
    }),
    tools,
    toolResolution: { presets: [preset] },
    mode: "stream",
    maxSteps: 8,
    cards,
    meter,
    meteringMetadata: { experience: opts.experience },
    ...(opts.threadStore ? { threadStore: opts.threadStore } : {}),
  });

  return { client, cards, meter, modelCalls: () => calls };
}

/** Resolve after `ms`, or reject when `signal` aborts: a simulated wait inside a tool must honour Stop. */
export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    if (ms <= 0) return resolve();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
