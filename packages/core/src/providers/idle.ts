// A silence timeout for a model call.
//
// A stream that stops sending without closing holds the run until the transport's own timeout, which can be minutes.
// `withIdleTimeout` gives the call a limit on silence instead: when no event has arrived for `idleMs` the call is
// aborted and fails with `AgentError("timeout")`, the kind the retry policy treats as retryable. It does not retry and
// it does not choose what to do with text already shown; that is the host's (see docs/guide/long-runs.md).

import { AgentError } from "../errors.js";
import { wrapProvider } from "./wrap.js";
import type { CallOptions, NormalizedRequest, Provider, StreamEvent } from "./types.js";

export type IdleInfo = {
  provider: string;
  model: string;
  /** The silence that was allowed, in ms. */
  idleMs: number;
  /** How many events had arrived before the silence. 0 means the call never began to answer. */
  events: number;
};

export type IdleTimeoutOptions = {
  /** The longest silence between events, in ms; or a function of the request, for a limit that depends on the model or the step. */
  idleMs: number | ((request: NormalizedRequest) => number);
  /** The longest wait for the FIRST event, in ms. Default: `idleMs`. A model that thinks first may need more. */
  firstEventMs?: number;
  /** The longest a non-streaming `generate` call may take, in ms. Default: no limit. */
  generateMs?: number;
  /** Called once when a call is cut, before the error is thrown. For logs and counters; an error it throws is ignored. */
  onIdle?: (info: IdleInfo) => void;
};

function limit(name: string, value: number): number {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be a number of milliseconds above 0, not ${String(value)}.`);
  return value;
}

/** A provider whose calls are cut after too long a silence. */
export function withIdleTimeout(provider: Provider, options: IdleTimeoutOptions): Provider {
  if (typeof options.idleMs === "number") limit("idleMs", options.idleMs);
  if (options.firstEventMs !== undefined) limit("firstEventMs", options.firstEventMs);
  if (options.generateMs !== undefined) limit("generateMs", options.generateMs);

  const cut = (info: IdleInfo, what: string): AgentError => {
    try {
      options.onIdle?.(info);
    } catch {
      /* a logger must not change what the run sees */
    }
    return new AgentError("timeout", `The model ${what} for ${Math.round(info.idleMs / 1000)} s.`, {
      provider: info.provider,
      detail: { idle: true, idleMs: info.idleMs, events: info.events },
    });
  };

  return wrapProvider(provider, {
    async *stream(next, request, callOptions: CallOptions = {}) {
      const idleMs = typeof options.idleMs === "function" ? limit("idleMs", options.idleMs(request)) : options.idleMs;
      const firstMs = options.firstEventMs ?? idleMs;
      const inner = new AbortController();
      const outer = callOptions.signal;
      const follow = () => inner.abort();
      if (outer?.aborted) inner.abort();
      else outer?.addEventListener("abort", follow, { once: true });

      // One timer for the whole call: it wakes at the deadline, and if an event came meanwhile it sleeps again for what is left.
      let last = Date.now();
      let events = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let fire: (() => void) | undefined;
      const silent = new Promise<"idle">((resolve) => (fire = () => resolve("idle")));
      const arm = (ms: number) => {
        timer = setTimeout(() => {
          const allowed = events === 0 ? firstMs : idleMs;
          const left = last + allowed - Date.now();
          if (left > 0) arm(left);
          else fire?.();
        }, ms);
      };
      arm(firstMs);

      const it = next(request, { ...callOptions, signal: inner.signal })[Symbol.asyncIterator]();
      let finished = false;
      try {
        for (;;) {
          const step = await Promise.race([it.next(), silent]);
          if (step === "idle") {
            inner.abort();
            const info: IdleInfo = { provider: provider.id, model: request.model, idleMs: events === 0 ? firstMs : idleMs, events };
            throw cut(info, events === 0 ? "did not start answering" : "went silent");
          }
          if (step.done) {
            finished = true;
            return;
          }
          last = Date.now();
          events++;
          yield step.value as StreamEvent;
        }
      } finally {
        clearTimeout(timer);
        outer?.removeEventListener("abort", follow);
        // A call we cut may never settle (a provider that ignores its signal): do not wait for it.
        if (!finished) void Promise.resolve(it.return?.(undefined)).catch(() => {});
      }
    },
    async generate(next, request, callOptions: CallOptions = {}) {
      const ms = options.generateMs;
      if (!ms) return next(request, callOptions);
      const inner = new AbortController();
      const outer = callOptions.signal;
      const follow = () => inner.abort();
      if (outer?.aborted) inner.abort();
      else outer?.addEventListener("abort", follow, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          inner.abort();
          reject(cut({ provider: provider.id, model: request.model, idleMs: ms, events: 0 }, "did not answer"));
        }, ms);
      });
      try {
        return await Promise.race([next(request, { ...callOptions, signal: inner.signal }), late]);
      } finally {
        clearTimeout(timer);
        outer?.removeEventListener("abort", follow);
      }
    },
  });
}
