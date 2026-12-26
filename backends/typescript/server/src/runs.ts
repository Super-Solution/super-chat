// Durable runs: a turn that outlives the request that started it, and the process that was running it.
//
//   const runs = createRunHost({ store: createSqlRunStore({ query }), prepare, onFinish });
//   runs.work();                                   // in each process that runs turns
//   const http = createRunHandler(runs, { subject, turn });
//
// A worker takes a run, drives `runAgent`, and appends every event and the newest checkpoint to the store,
// numbered without gaps. Followers read that log from any number they last saw, so a dropped connection or a
// reload loses nothing. When a worker dies, its lease runs out and another continues from the checkpoint; it
// logs a `run-snapshot` first, so what followers hold is replaced by what the new attempt can stand on.
//
// What this does not promise: tools are at-least-once (see `onCheckpoint` in core), a model step that had not
// answered is asked again, and `onFinish` may be called more than once for one run.
//
// The client half is `createRunRunner` in `@supersolutions/super-chat-client`.

import {
  AgentError,
  canonicalJson,
  initialRunState,
  reduceRunEvent,
  runAgent,
  toAgentError,
  type Card,
  type CardAction,
  type ContentPart,
  type Message,
  type RunCheckpoint,
  type RunConfig,
  type RunEvent,
  type RunState,
} from "@supersolutions/super-chat-core";
import { BodyTooLarge, readBounded } from "./handler.js";
import type { FinalRunStatus, LoggedRunEvent, RunBatch, RunStatus, RunStore, StoredRun } from "./run-store.js";

export type RunContext = { id: string; subject: string; threadId: string; messages: Message[]; input?: unknown };

/** What `prepare` returns: a `runAgent` config without the parts the host supplies itself. */
export type RunSetup = Omit<RunConfig, "signal" | "resume" | "onCheckpoint" | "onUserDecision">;

export type FinishedRun = RunContext & {
  status: FinalRunStatus;
  /** The run folded by the same reducer the client uses: the answer's parts, its cards and usage. */
  state: RunState;
};

export type RunHostOptions = {
  store: RunStore;
  /** The config for one run: provider, tools, `vars` for this `subject`. Called again when a run is taken over. */
  prepare: (run: RunContext) => RunSetup | Promise<RunSetup>;
  /**
   * The turn is over: save the answer. Called before followers are told, so a client that reloads on
   * `run-finish` finds it saved. May be called again for the same run after a crash: write by `run.id`.
   */
  onFinish?: (run: FinishedRun) => unknown;
  /**
   * What goes in the log, which is what followers receive. Default `publicRunEvent`, which drops the system
   * prompt (`context-built`) and `metering`. Return `null` to drop an event; the ones a follower cannot do
   * without (`run-finish`, `awaiting-user`, `user-responded`) are kept whatever this says.
   */
  publish?: (event: RunEvent) => RunEvent | null;
  /** Runs this process drives at once. One waiting on a person does not count. Default 4. */
  concurrency?: number;
  /** How long a silent worker keeps a run before another may take it. Default 30 seconds. */
  leaseMs?: number;
  /** How often the store is asked for new runs, answers, cancels and events. Default 500 ms. */
  pollMs?: number;
  /** How long events are gathered before they are written. Default 50 ms. */
  flushMs?: number;
  /** Times a run may be taken before it is given up as failed. Default 5. */
  maxAttempts?: number;
  now?: () => number;
  /** A store or `prepare` failure. Default: `console.warn`. */
  onError?: (error: unknown, runId?: string) => void;
};

export type RunSnapshot = {
  id: string;
  status: RunStatus;
  /** The last event folded in: follow from here. */
  seq: number;
  parts: ContentPart[];
  cards: Card[];
  usage: RunState["usage"];
  steps: number;
  pendingCard?: Card;
};

export type RunHost = {
  /** Queue a turn. Throws `RunBusyError` when the thread already has an unfinished one. */
  start(subject: string, turn: { threadId: string; messages: Message[]; input?: unknown }): Promise<{ id: string }>;
  /** Start taking runs in this process. */
  work(): void;
  /** Stop taking runs and hand back the ones in progress, so another process continues them at once. */
  stop(): Promise<void>;
  active(subject: string, threadId: string): Promise<{ id: string } | undefined>;
  /** Undefined when there is no such run of this person's. */
  status(subject: string, id: string): Promise<RunStatus | undefined>;
  /** Undefined when there is no such run of this person's. */
  snapshot(subject: string, id: string): Promise<RunSnapshot | undefined>;
  /** The run's events numbered above `after`, live until the run is over. Nothing for someone else's run. */
  follow(subject: string, id: string, options?: { after?: number; signal?: AbortSignal }): AsyncGenerator<LoggedRunEvent>;
  /** Answer a card. False when the run is not waiting on that call. */
  respond(subject: string, id: string, action: CardAction): Promise<boolean>;
  /** False when there is no such unfinished run. */
  cancel(subject: string, id: string): Promise<boolean>;
};

export class RunBusyError extends Error {
  constructor(readonly runId?: string) {
    super("This thread already has a turn running.");
    this.name = "RunBusyError";
  }
}

/** The default `publish`: everything but the system prompt and the host's metering records. */
export const publicRunEvent = (event: RunEvent): RunEvent | null =>
  event.type === "context-built" || event.type === "metering" ? null : event;

const PAGE = 500;
const isFinal = (status: RunStatus) => status === "done" || status === "failed" || status === "cancelled";

/** An event as it is logged: this run's id, plain JSON, or `null` when `publish` drops it. */
function wire(event: RunEvent, runId: string, publish: (event: RunEvent) => RunEvent | null): RunEvent | null {
  let own = event;
  if (own.type === "run-start" || own.type === "run-resumed" || own.type === "run-finish") own = { ...own, runId };
  // An Error's message is not enumerable: spelled out, or it would be logged without one.
  if (own.type === "error") {
    const error = toAgentError(own.error);
    own = { ...own, error: { name: error.name, kind: error.kind, message: error.message } };
  }
  const essential = own.type === "run-finish" || own.type === "awaiting-user" || own.type === "user-responded";
  const out = publish(own) ?? (essential ? own : null);
  if (!out) return null;
  try {
    return JSON.parse(JSON.stringify(out)) as RunEvent;
  } catch {
    // A tool returned something JSON cannot hold. The run goes on; followers are told the result is missing.
    return out.type === "tool-result" ? { ...out, output: { error: "This result cannot be sent." } } : null;
  }
}

/**
 * What a new attempt can stand on, taken from the checkpoint rather than the log: the log may hold the
 * unfinished step's half-written text, which is about to be written again.
 */
function takeoverSnapshot(checkpoint: RunCheckpoint | undefined, seen: RunState): RunEvent {
  if (!checkpoint) return { type: "run-snapshot", parts: [], cards: [], usage: {}, steps: 0 };
  const logged = new Map(seen.parts.flatMap((p) => (p.type === "tool-result" ? [[p.callId, p] as const] : [])));
  const parts: ContentPart[] = [];
  const settle = (result: { callId: string; name: string; output: unknown; failure?: string; ms?: number }) => {
    const at = parts.findIndex((p) => p.type === "tool-call" && p.callId === result.callId && p.status === "running");
    const call = parts[at];
    if (call?.type === "tool-call") parts[at] = { ...call, status: result.failure ? "error" : "done" };
    parts.push(
      logged.get(result.callId) ?? {
        type: "tool-result",
        callId: result.callId,
        name: result.name,
        output: result.output,
        ...(result.ms === undefined ? {} : { ms: result.ms }),
        ...(result.failure ? { failure: result.failure as never } : {}),
      },
    );
  };
  for (const message of checkpoint.messages) {
    for (const part of message.parts) {
      if (message.role === "assistant") parts.push(part.type === "tool-call" ? { ...part, status: "running" } : part);
      else if (message.role === "tool" && part.type === "tool-result") settle(part);
    }
  }
  const { state } = checkpoint;
  // The step in progress: its results are not in a message yet.
  if (state.phase !== "model") for (const result of state.results ?? []) settle(result);
  const settled = new Set(parts.flatMap((p) => (p.type === "tool-result" ? [p.callId] : [])));
  // A card of a call with no result is drawn again when the call runs again.
  const cards = seen.cards.filter((c) => !c.callId || settled.has(c.callId));
  return { type: "run-snapshot", parts, cards, usage: state.usage, steps: state.step + 1 };
}

type Driven = { waiting: number; poke(): Promise<void>; handBack(): Promise<void> };

export function createRunHost(options: RunHostOptions): RunHost {
  const { store } = options;
  if (!store || typeof options.prepare !== "function") throw new TypeError("createRunHost needs a `store` and a `prepare(run)` function.");
  const publish = options.publish ?? publicRunEvent;
  const concurrency = options.concurrency ?? 4;
  const leaseMs = options.leaseMs ?? 30_000;
  const pollMs = options.pollMs ?? 500;
  const flushMs = options.flushMs ?? 50;
  const maxAttempts = options.maxAttempts ?? 5;
  const now = options.now ?? Date.now;
  const report = options.onError ?? ((error: unknown, runId?: string) => console.warn(`superchat run ${runId ?? ""}:`, error));
  const beatMs = Math.min(pollMs, Math.max(10, Math.floor(leaseMs / 3)));

  const driven = new Map<string, Driven>();
  const followers = new Map<string, Set<() => void>>();
  const wake = (id: string) => followers.get(id)?.forEach((listener) => listener());
  let working = false;
  let taking = false;
  let again = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  async function readAll(id: string): Promise<LoggedRunEvent[]> {
    const log: LoggedRunEvent[] = [];
    for (;;) {
      const page = await store.read(id, log.at(-1)?.seq ?? 0, PAGE);
      log.push(...page);
      if (page.length < PAGE) return log;
    }
  }

  async function take(): Promise<void> {
    if (!working) return;
    if (taking) {
      again = true;
      return;
    }
    taking = true;
    try {
      do {
        again = false;
        while (working && [...driven.values()].filter((run) => !run.waiting).length < concurrency) {
          const owner = `own_${crypto.randomUUID()}`;
          const at = now();
          const run = await store.claim(owner, at, at + leaseMs);
          if (!run) break;
          if (working) drive(run, owner);
          else await store.release(run.id, owner);
        }
      } while (again);
    } catch (e) {
      report(e);
    } finally {
      taking = false;
    }
  }

  /** Run one claimed run to its end, or until this process no longer holds it. */
  function drive(run: StoredRun, owner: string): void {
    const abort = new AbortController();
    // Nothing more is written: the lease is lost, the host is stopping, or the store failed. What the loop says
    // after this is the noise of being aborted, and must not reach the log or the checkpoint.
    let frozen = false;
    let events: RunEvent[] = [];
    let checkpoint: RunCheckpoint | undefined;
    const asking = new Set<string>();
    // A run taken over starts with nobody asked: what the last attempt was waiting on is cleared, then asked again.
    let askingChanged = !!run.waiting?.length;
    let writing: Promise<void> = Promise.resolve();
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let answers = run.answers;
    let state = initialRunState(run.id, "stream");
    const waiters = new Set<() => void>();
    const nudge = () => {
      for (const waiter of waiters) waiter();
      waiters.clear();
    };
    const freeze = () => {
      frozen = true;
      abort.abort();
      nudge();
    };

    const flush = () => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      writing = writing.then(async () => {
        if (frozen || (!events.length && !checkpoint && !askingChanged)) return;
        const batch: RunBatch = { events, ...(checkpoint ? { checkpoint } : {}), ...(askingChanged ? { waiting: [...asking] } : {}) };
        events = [];
        checkpoint = undefined;
        askingChanged = false;
        try {
          if (await store.append(run.id, owner, batch)) wake(run.id);
          else freeze();
        } catch (e) {
          // The batch and its checkpoint went in together or not at all, so another attempt starts from a sound one.
          report(e, run.id);
          freeze();
        }
      });
      return writing;
    };
    const soon = () => {
      flushTimer ??= setTimeout(() => void flush(), flushMs);
    };

    const push = (event: RunEvent) => {
      if (frozen) return;
      const out = wire(event, run.id, publish);
      if (!out) return;
      state = reduceRunEvent(state, out);
      if (out.type === "awaiting-user") questions.set(out.card.id, canonicalJson(out.card.spec));
      events.push(out);
      if (out.type === "awaiting-user" || out.type === "user-responded") {
        if (out.type === "awaiting-user") asking.add(out.callId);
        else asking.delete(out.callId);
        askingChanged = true;
        void flush();
      } else soon();
    };

    const beat = async () => {
      if (frozen) return;
      try {
        const signals = await store.beat(run.id, owner, now() + leaseMs);
        if (!signals) return freeze();
        answers = signals.answers;
        if (signals.cancelRequested) abort.abort();
        nudge();
      } catch (e) {
        report(e, run.id);
      }
    };

    const self: Driven = {
      waiting: 0,
      poke: beat,
      async handBack() {
        await flush();
        freeze();
        await store.release(run.id, owner);
      },
    };

    // An answer is used for the question it was given to and no other: a call run again after a takeover may ask
    // something else, and an old "yes" must not approve it. So answers are matched by what the card said, each once.
    const questions = new Map<string, string>(); // card id -> what it asked
    const used = new Set<number>();
    const decide = async (callId: string, card: Card): Promise<CardAction> => {
      const question = canonicalJson(card.spec);
      self.waiting += 1;
      void take();
      try {
        for (;;) {
          if (abort.signal.aborted) return { cardId: card.id, callId, kind: "cancel", type: "cancel", at: now() };
          const at = answers.findIndex((a, i) => !used.has(i) && a.callId === callId && questions.get(a.cardId) === question);
          if (at >= 0) {
            used.add(at);
            return { ...answers[at]!, cardId: card.id };
          }
          await new Promise<void>((resolve) => waiters.add(resolve));
        }
      } finally {
        self.waiting -= 1;
      }
    };

    const context: RunContext = {
      id: run.id,
      subject: run.subject,
      threadId: run.threadId,
      messages: run.messages,
      ...(run.input === undefined ? {} : { input: run.input }),
    };

    /** Save the answer, then close the run and tell followers, in that order. */
    const close = async (status: FinalRunStatus, finish: RunEvent) => {
      await flush();
      if (frozen) return;
      const last = wire(finish, run.id, publish)!;
      if (options.onFinish) {
        try {
          await options.onFinish({ ...context, status, state: reduceRunEvent(state, last) });
        } catch (e) {
          report(e, run.id);
          // Left unfinished, to be tried again when the lease runs out.
          if (run.attempts < maxAttempts) return;
        }
      }
      if (!frozen && (await store.finish(run.id, owner, status, [last]))) wake(run.id);
    };

    const work = async () => {
      const log = await readAll(run.id);
      for (const { event } of log) {
        state = reduceRunEvent(state, event);
        if (event.type === "awaiting-user") questions.set(event.card.id, canonicalJson(event.card.spec));
      }
      const finished = (finishReason: "cancelled" | "error"): RunEvent => ({
        type: "run-finish",
        runId: run.id,
        finishReason,
        usage: state.usage,
        steps: state.steps,
      });
      if (run.cancelRequested) return close("cancelled", finished("cancelled"));
      if (run.attempts > maxAttempts) {
        push({ type: "error", error: new AgentError("unknown", "This turn could not be completed."), recoverable: false });
        return close("failed", finished("error"));
      }

      const setup = await options.prepare(context);
      if (frozen) return;
      let takeover = log.length > 0;
      let finish: Extract<RunEvent, { type: "run-finish" }> | undefined;
      const loop = runAgent(run.messages, {
        ...setup,
        signal: abort.signal,
        ...(run.checkpoint ? { resume: run.checkpoint } : {}),
        onCheckpoint: (next) => {
          if (frozen) return;
          checkpoint = next;
          soon();
        },
        onUserDecision: decide,
      });
      for await (const event of loop) {
        if (frozen) return;
        // Held back until the answer is saved: `close` writes it.
        if (event.type === "run-finish") {
          finish = event;
          continue;
        }
        push(event);
        if (takeover) {
          takeover = false;
          push(takeoverSnapshot(run.checkpoint, state));
        }
      }
      if (!finish) throw new Error("The run ended without run-finish.");
      const status = finish.finishReason === "error" ? "failed" : finish.finishReason === "cancelled" ? "cancelled" : "done";
      await close(status, finish);
    };

    driven.set(run.id, self);
    const heartbeat = setInterval(() => void beat(), beatMs);
    void work()
      .catch((e) => report(e, run.id))
      .finally(() => {
        clearInterval(heartbeat);
        clearTimeout(flushTimer);
        if (driven.get(run.id) === self) driven.delete(run.id);
        void take();
      });
  }

  const owned = async (subject: string, id: string) => {
    const head = await store.head(id);
    return head && head.subject === subject ? head : undefined;
  };

  return {
    async start(subject, { threadId, messages, input }) {
      if (!subject || !threadId) throw new TypeError("start needs a `subject` and a `threadId`.");
      const id = `run_${crypto.randomUUID()}`;
      const created = await store.create({ id, subject, threadId, messages, ...(input === undefined ? {} : { input }), createdAt: now() });
      if (!created) throw new RunBusyError((await store.active(subject, threadId))?.id);
      void take();
      return { id };
    },
    work() {
      if (working) return;
      working = true;
      timer = setInterval(() => void take(), pollMs);
      void take();
    },
    async stop() {
      working = false;
      clearInterval(timer);
      await Promise.all([...driven.values()].map((run) => run.handBack().catch((e) => report(e))));
    },
    active: (subject, threadId) => store.active(subject, threadId),
    status: async (subject, id) => (await owned(subject, id))?.status,
    async snapshot(subject, id) {
      // The status is read before the log, so a final one means the log is complete.
      const head = await owned(subject, id);
      if (!head) return undefined;
      const log = await readAll(id);
      const state = log.reduce((s, { event }) => reduceRunEvent(s, event), initialRunState(id, "stream"));
      return {
        id,
        status: head.status,
        seq: log.at(-1)?.seq ?? 0,
        parts: state.parts,
        cards: state.cards,
        usage: state.usage,
        steps: state.steps,
        ...(state.pendingCard ? { pendingCard: state.pendingCard } : {}),
      };
    },
    async *follow(subject, id, { after = 0, signal } = {}) {
      if (!(await owned(subject, id))) return;
      let woken = false;
      let resume: (() => void) | undefined;
      const listener = () => {
        woken = true;
        resume?.();
      };
      const listeners = followers.get(id) ?? new Set();
      followers.set(id, listeners.add(listener));
      signal?.addEventListener("abort", listener);
      try {
        let seq = after;
        while (!signal?.aborted) {
          woken = false;
          const head = await store.head(id);
          if (!head) return;
          const page = await store.read(id, seq, PAGE);
          for (const logged of page) {
            seq = logged.seq;
            yield logged;
          }
          if (page.length === PAGE) continue;
          if (isFinal(head.status)) return;
          if (woken) continue;
          // A worker in this process wakes us; one elsewhere is found by asking again.
          await new Promise<void>((resolve) => {
            const wait = setTimeout(resolve, pollMs);
            resume = () => {
              clearTimeout(wait);
              resolve();
            };
          });
          resume = undefined;
        }
      } finally {
        signal?.removeEventListener("abort", listener);
        listeners.delete(listener);
        if (!listeners.size) followers.delete(id);
      }
    },
    async respond(subject, id, action) {
      if (!action?.callId || !(await owned(subject, id))) return false;
      // The answer has to name a card this run showed for that call: it is how the answer is matched to the question.
      const log = await readAll(id);
      const shown = log.some(({ event }) => event.type === "awaiting-user" && event.callId === action.callId && event.card.id === action.cardId);
      if (!shown) return false;
      const recorded = await store.respond(id, action.callId, action);
      if (recorded) await driven.get(id)?.poke();
      return recorded;
    },
    async cancel(subject, id) {
      if (!(await owned(subject, id))) return false;
      const cancelled = await store.cancel(id);
      if (cancelled) await driven.get(id)?.poke();
      return cancelled;
    },
  };
}

// ── HTTP ────────────────────────────────────────────────────────────────────

export type RunHandlerOptions = {
  /** The signed-in person, from your session. `false` (401) or a `Response` refuses. */
  subject: (req: Request) => string | false | Response | Promise<string | false | Response>;
  /**
   * Turn a request body into the run to queue. This is where you check the thread is theirs and load its
   * history; a history taken from the browser can say anything. Return a `Response` to refuse.
   */
  turn: (
    body: RunRequest,
    subject: string,
    req: Request,
  ) => { threadId: string; messages: Message[]; input?: unknown } | Response | Promise<{ threadId: string; messages: Message[]; input?: unknown } | Response>;
  /** Where the handler is mounted. Default `"/api/runs"`. */
  basePath?: string;
  /** Default 1 MB. */
  maxBodyBytes?: number;
  /** How often an idle stream sends a comment, so a proxy keeps it open. Default 15 seconds. */
  keepAliveMs?: number;
};

/** What `createRunRunner` sends to start a turn. */
export type RunRequest = {
  threadId: string;
  kind?: "send" | "regenerate" | "edit" | "surface-event";
  /** The newest message of the thread: the person's. */
  message?: Message;
  forceSkillIds?: string[];
  temporary?: boolean;
};

/**
 * The routes `createRunRunner` follows:
 *
 * - `POST {base}` queues a turn (201 `{ id }`, 409 while the thread has one running)
 * - `GET {base}?threadId=` the thread's unfinished run (200 `{ id }` or 204)
 * - `GET {base}/{id}` what it has produced so far
 * - `GET {base}/{id}/events?after=n` its events as SSE, `id:` carrying each one's number
 * - `POST {base}/{id}/respond` answers a card; `POST {base}/{id}/cancel` stops the run
 *
 * Someone else's run answers 404. A POST must be `application/json`, so another site's form cannot send one.
 */
export function createRunHandler(host: RunHost, options: RunHandlerOptions): (req: Request) => Promise<Response> {
  if (typeof options?.subject !== "function" || typeof options.turn !== "function") {
    throw new TypeError("createRunHandler needs `subject(req)` and `turn(body, subject, req)` functions.");
  }
  const basePath = (options.basePath ?? "/api/runs").replace(/\/+$/, "");
  const limit = options.maxBodyBytes ?? 1_000_000;
  const keepAliveMs = options.keepAliveMs ?? 15_000;
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
  const fail = (message: string, status: number, headers?: Record<string, string>) => json({ error: { message } }, status, headers);
  const empty = (status: number) => new Response(null, { status });

  const stream = (subject: string, id: string, after: number, left: AbortSignal) => {
    // The reader is gone when the body is cancelled or the request aborts; servers differ in which they do.
    const gone = new AbortController();
    if (left.aborted) gone.abort();
    else left.addEventListener("abort", () => gone.abort(), { once: true });
    const events = host.follow(subject, id, { after, signal: gone.signal });
    const encoder = new TextEncoder();
    let ping: ReturnType<typeof setInterval> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        ping = setInterval(() => {
          if ((controller.desiredSize ?? 0) > 0) controller.enqueue(encoder.encode(": keep-alive\n\n"));
        }, keepAliveMs);
      },
      async pull(controller) {
        try {
          const next = await events.next();
          if (next.done || gone.signal.aborted) {
            clearInterval(ping);
            controller.close();
          } else controller.enqueue(encoder.encode(`id: ${next.value.seq}\ndata: ${JSON.stringify(next.value.event)}\n\n`));
        } catch (e) {
          clearInterval(ping);
          // A cancelled body is closed already; there is nobody left to tell.
          if (!gone.signal.aborted) controller.error(e);
        }
      },
      cancel() {
        clearInterval(ping);
        gone.abort();
      },
    });
    return new Response(body, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" },
    });
  };

  return async (req) => {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "");
    if (path !== basePath && !path.startsWith(`${basePath}/`)) return fail("Not found.", 404);
    const [id, action, ...extra] = path.slice(basePath.length + 1).split("/").filter(Boolean);
    if (extra.length || (action !== undefined && !["events", "respond", "cancel"].includes(action))) return fail("Not found.", 404);
    const allowed = id === undefined ? "GET, POST" : action === undefined || action === "events" ? "GET" : "POST";
    const method = req.method.toUpperCase();
    if (!allowed.split(", ").includes(method)) return fail(`Method ${method} is not allowed here.`, 405, { allow: allowed });

    const subject = await options.subject(req);
    if (subject instanceof Response) return subject;
    if (!subject) return fail("Not authorized.", 401);

    if (method === "GET") {
      if (id === undefined) {
        const threadId = url.searchParams.get("threadId");
        if (!threadId) return fail("Pass `threadId`.", 400);
        const run = await host.active(subject, threadId);
        return run ? json({ id: run.id }) : empty(204);
      }
      if (action === undefined) {
        const snapshot = await host.snapshot(subject, id);
        return snapshot ? json(snapshot) : fail("Not found.", 404);
      }
      // Not `snapshot`: a reconnect should not read the whole log to learn the run is theirs.
      if (!(await host.status(subject, id))) return fail("Not found.", 404);
      const after = Number(url.searchParams.get("after") ?? req.headers.get("last-event-id") ?? 0);
      if (!Number.isInteger(after) || after < 0) return fail("`after` is a whole number.", 400);
      return stream(subject, id, after, req.signal);
    }

    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return fail("Send application/json.", 415);
    let body: unknown;
    try {
      body = JSON.parse((await readBounded(req, limit)) || "{}");
    } catch (e) {
      return e instanceof BodyTooLarge ? fail("Request body is too large.", 413) : fail("Body must be JSON.", 400);
    }
    if (typeof body !== "object" || body === null) return fail("Body must be a JSON object.", 400);

    if (action === "cancel") return (await host.cancel(subject, id!)) ? empty(204) : fail("Not found.", 404);
    if (action === "respond") {
      const answer = body as CardAction;
      if (typeof answer.callId !== "string" || typeof answer.cardId !== "string" || !["submit", "select", "confirm", "cancel", "dismiss"].includes(answer.type)) {
        return fail("Send the card's answer: `cardId`, `callId` and `type`.", 400);
      }
      return (await host.respond(subject, id!, answer)) ? empty(204) : fail("Nothing is waiting on that answer.", 409);
    }

    const request = body as RunRequest;
    if (typeof request.threadId !== "string" || !request.threadId) return fail("Pass `threadId`.", 400);
    const turn = await options.turn(request, subject, req);
    if (turn instanceof Response) return turn;
    try {
      return json(await host.start(subject, turn), 201);
    } catch (e) {
      if (e instanceof RunBusyError) return json({ error: { message: e.message }, id: e.runId }, 409);
      throw e;
    }
  };
}
