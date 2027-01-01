// The client half of a durable run: a `TurnRunner` for the routes `createRunHandler` serves
// (`@supersolutions/super-harness-server/host`).
//
//   const client = new AgentClient(serverRunConfig({ runner: createRunRunner(), threadStore }));
//
// It starts the turn, follows its numbered events and, when the connection drops, asks again from the last
// number it saw, so nothing is shown twice or lost. `client.resume()` picks up a thread's live turn after a
// reload. Cards are answered through `client.respond`; stop cancels the run, leaving the thread does not.

import { AgentError, CLIENT_TOOL_CARD, parseSSE, type AgentErrorKind, type CardAction, type ClientToolRunner, type RunEvent } from "@supersolutions/super-harness-core";
import type { TurnRunner } from "./client.js";

export type RunRunnerOptions = {
  /** Where `createRunHandler` is mounted. Default `"/api/runs"`. */
  url?: string;
  fetch?: typeof fetch;
  /** Sent with every request: an `Authorization` header, a CSRF token. */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  /** Connections lost in a row, with nothing received, before the turn is reported as failed. Default 5. */
  retries?: number;
  /** The first wait before reconnecting; it doubles each time, to at most ten seconds. Default 500 ms. */
  retryDelayMs?: number;
  /**
   * Runs the tools the agent declares with `client: true`, on this screen, and answers for them. A call it returns
   * `undefined` for is shown as a card, like any other question.
   */
  clientTools?: ClientToolRunner;
};

/** A refusal no retry can change. */
class Refused extends Error {}

/** A connection that lasted this long was working: losing it does not count against `retries`. */
const HELD_MS = 5_000;

export function createRunRunner(options: RunRunnerOptions = {}): TurnRunner {
  const base = (options.url ?? "/api/runs").replace(/\/+$/, "");
  const retries = options.retries ?? 5;
  const retryDelayMs = options.retryDelayMs ?? 500;
  const send: typeof fetch = options.fetch ?? ((input, init) => fetch(input, init));

  const request = async (path: string, init: RequestInit = {}) => {
    const extra = typeof options.headers === "function" ? await options.headers() : options.headers;
    return send(`${base}${path}`, { ...init, headers: { ...extra, ...(init.body ? { "content-type": "application/json" } : {}) } });
  };
  const post = (path: string, body: unknown, init: RequestInit = {}) => request(path, { ...init, method: "POST", body: JSON.stringify(body) });

  const refusal = async (response: Response) => {
    let said: unknown;
    try {
      said = ((await response.json()) as { error?: { message?: unknown } }).error?.message;
    } catch {
      // Not every refusal comes with words.
    }
    const message = typeof said === "string" ? said : `The server refused the turn (${response.status}).`;
    const passing = response.status >= 500 || response.status === 408 || response.status === 429;
    return passing ? new Error(message) : new Refused(message);
  };
  const read = async <T>(response: Response): Promise<T> => {
    if (!response.ok) throw await refusal(response);
    return (await response.json()) as T;
  };

  const wait = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(Object.assign(new Error("The turn was stopped."), { name: "AbortError" }));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", stop);
        resolve();
      }, ms);
      if (signal?.aborted) stop();
      else signal?.addEventListener("abort", stop, { once: true });
    });

  return async function* runner(messages, config, turn) {
    const signal = config.signal;
    let id: string | undefined;
    let over = false;
    // Not every `fetch` stops a body being read when its signal aborts, so the abort is raced too.
    const aborted = new Promise<never>((_resolve, reject) => {
      const stop = () => reject(Object.assign(new Error("The turn was stopped."), { name: "AbortError" }));
      if (signal?.aborted) stop();
      else signal?.addEventListener("abort", stop, { once: true });
    });
    aborted.catch(() => {});
    // The cards the person has been asked about and not yet answered, by call.
    const decisions = new Map<string, Promise<CardAction>>();
    const ask = (event: Extract<RunEvent, { type: "awaiting-user" }>) => {
      if (!config.onUserDecision) return;
      const decision = config.onUserDecision(event.callId, event.card).then((action) => ({ ...action, callId: event.callId }));
      // Raced below; while nothing is racing it, a rejection (the person left the thread) is not unhandled.
      decision.catch(() => {});
      decisions.set(event.callId, decision);
    };
    // A tool for this screen is run and answered here: the person is not asked, so no card is shown for it.
    const running = new Set<string>();
    const runHere = (event: Extract<RunEvent, { type: "awaiting-user" }>, resumed: boolean) => {
      const spec = event.card.spec as { kind: string; name?: unknown; input?: unknown; approved?: unknown };
      if (!options.clientTools || spec.kind !== CLIENT_TOOL_CARD) return false;
      const call = { callId: event.callId, name: String(spec.name), input: spec.input, approved: spec.approved === true, resumed, ...(signal ? { signal } : {}) };
      let result: Promise<unknown> | undefined;
      try {
        result = options.clientTools(call);
      } catch (e) {
        result = Promise.reject(e);
      }
      if (!result) return false;
      running.add(event.callId);
      const said = (value: unknown): CardAction => ({ cardId: event.card.id, callId: event.callId, kind: CLIENT_TOOL_CARD, type: "submit", value, at: Date.now() });
      // A tool that gives nothing back still ran; one that throws says why, to the model.
      const decision = result.then(
        (value) => said(value ?? { done: true }),
        (e) => said({ error: e instanceof Error ? e.message : String(e) }),
      );
      decisions.set(event.callId, decision);
      return true;
    };
    const answer = async (action: CardAction) => {
      decisions.delete(action.callId!);
      // A stop also resolves the card, as "cancel": that is not the person's answer. The run is cancelled below.
      if (turn.stopRequested) return;
      for (let attempt = 0; ; attempt += 1) {
        try {
          const response = await post(`/${id}/respond`, action);
          // 409: answered already, from here or elsewhere. 403 on a tool run here: the turn is someone else's.
          if (response.ok || response.status === 409 || (response.status === 403 && action.kind === CLIENT_TOOL_CARD)) return;
          throw await refusal(response);
        } catch (e) {
          if (e instanceof Refused || attempt >= retries) throw e;
          await wait(Math.min(retryDelayMs * 2 ** attempt, 10_000), signal);
        }
      }
    };

    try {
      let after = 0;
      if (turn.kind === "resume") {
        const active = await request(`?threadId=${encodeURIComponent(turn.threadId)}`, { signal });
        if (active.status === 204) return;
        id = (await read<{ id: string }>(active)).id;
        const seen = await read<
          Omit<Extract<RunEvent, { type: "run-snapshot" }>, "type"> & { seq: number; pendingCard?: Extract<RunEvent, { type: "awaiting-user" }>["card"] }
        >(await request(`/${id}`, { signal }));
        after = seen.seq;
        yield { type: "run-start", runId: id, mode: config.mode ?? "stream" };
        yield { type: "run-snapshot", parts: seen.parts, cards: seen.cards, usage: seen.usage, steps: seen.steps };
        if (seen.pendingCard?.callId) {
          const event = { type: "awaiting-user" as const, callId: seen.pendingCard.callId, card: seen.pendingCard };
          if (!runHere(event, true)) {
            yield event;
            ask(event);
          }
        }
      } else {
        // Not aborted by `signal`: a run queued with the reply lost could not be cancelled.
        const started = await post("", {
          threadId: turn.threadId,
          kind: turn.kind,
          message: messages.at(-1),
          // The server keeps its own history: redoing or editing names which of the person's messages this one
          // replaces. A reminder or a summary in their place is not one of theirs.
          ...(turn.kind === "regenerate" || turn.kind === "edit"
            ? { userTurn: messages.filter((m) => m.role === "user" && m.metadata?.superchat === undefined).length - 1 }
            : {}),
          ...(config.forceSkillIds?.length ? { forceSkillIds: config.forceSkillIds } : {}),
          ...(turn.temporary ? { temporary: true } : {}),
        });
        id = (await read<{ id: string }>(started)).id;
        if (signal?.aborted) return;
      }

      let failures = 0;
      for (;;) {
        const opened = Date.now();
        let heard = false;
        try {
          const response = await request(`/${id}/events?after=${after}`, { signal });
          if (!response.ok || !response.body) throw await refusal(response);
          const frames = parseSSE(response.body);
          const nextFrame = () => {
            const next = frames.next();
            next.catch(() => {});
            return next;
          };
          let next = nextFrame();
          try {
            for (;;) {
              const first = await Promise.race([
                aborted,
                ...[...decisions.values()].map((decision) => decision.then((action) => ({ action }))),
                next.then((frame) => ({ frame })),
              ]);
              if ("action" in first) {
                await answer(first.action);
                continue;
              }
              if (first.frame.done) break;
              const { data, id: seq } = first.frame.value;
              next = nextFrame();
              let event = JSON.parse(data) as RunEvent;
              if (Number(seq) > after) after = Number(seq);
              heard = true;
              if (event.type === "error") {
                const sent = event.error as { kind?: AgentErrorKind; message?: string } | undefined;
                event = { ...event, error: new AgentError(sent?.kind ?? "unknown", sent?.message ?? "The run failed.") };
              }
              if (event.type === "user-responded") {
                decisions.delete(event.callId);
                if (running.delete(event.callId)) continue;
              }
              if (event.type === "awaiting-user" && runHere(event, false)) continue;
              if (event.type === "run-finish") over = true;
              yield event;
              if (over) return;
              if (event.type === "awaiting-user") ask(event);
            }
          } finally {
            // Closes the connection, whether it ended or is being left behind.
            next.then(() => frames.return(undefined)).catch(() => {});
          }
        } catch (e) {
          if (signal?.aborted || e instanceof Refused || (e as { name?: unknown }).name === "AbortError") throw e;
        }
        failures = heard || Date.now() - opened >= HELD_MS ? 1 : failures + 1;
        if (failures > retries) throw new Error("Lost the connection to the run.");
        await wait(Math.min(retryDelayMs * 2 ** (failures - 1), 10_000), signal);
      }
    } finally {
      if (turn.stopRequested && id && !over) void post(`/${id}/cancel`, {}, { keepalive: true }).catch(() => {});
    }
  };
}
