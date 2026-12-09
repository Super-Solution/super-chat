import { AgentError, kindFromStatus, toAgentError } from "../errors.js";
import { DEFAULT_RETRY, type RetryPolicy } from "./types.js";

/** Full-jitter exponential backoff. Full jitter (not equal) because synchronized
 *  clients retrying a rate limit in lockstep is how a 429 becomes a 429 storm. */
export function backoffDelay(attempt: number, policy: RetryPolicy, retryAfterSec?: number): number {
  if (retryAfterSec != null && Number.isFinite(retryAfterSec)) {
    return Math.min(retryAfterSec * 1000, policy.maxDelayMs);
  }
  const ceiling = Math.min(policy.baseDelayMs * 2 ** attempt, policy.maxDelayMs);
  return Math.random() * ceiling;
}

export function parseRetryAfter(headers: Headers): number | undefined {
  const raw = headers.get("retry-after");
  if (!raw) return undefined;
  // Delta-seconds is digits (a fraction is tolerated), nothing else around it but spaces and tabs: `Number()` alone also reads
  // "0x10" as 16, "1e3" as 1000 and a blank as 0.
  const trimmed = raw.replace(/^[ \t]+|[ \t]+$/g, "");
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.max(0, Number(trimmed));
  // HTTP-date form, in the one format the header allows. `Date.parse` alone accepts "foo 1" as a date in 2001, which reads as
  // "retry now".
  if (/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(trimmed)) {
    const date = Date.parse(trimmed);
    if (Number.isFinite(date)) return Math.max(0, (date - Date.now()) / 1000);
  }
  return undefined;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    // An abort that already happened never fires again: waiting for it would sleep the whole delay.
    if (signal?.aborted) return reject(new AgentError("cancelled", "Request was cancelled."));
    const onAbort = () => {
      clearTimeout(t);
      reject(new AgentError("cancelled", "Request was cancelled."));
    };
    // `{once:true}` only detaches the listener once "abort" actually FIRES —
    // when the timer wins the race instead, it stays attached to the signal
    // for as long as the signal lives. A retry loop's signal is long-lived
    // (one AbortController for the whole call), so that leak accumulates one
    // stale listener per retry. Detach it explicitly on the timer-wins path too.
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/**
 * Retry `run` while it fails transiently. Non-retryable failures (auth, bad
 * request, content filter) throw on the first attempt — retrying them just
 * burns quota and delays the real error reaching the user.
 */
export async function withRetry<T>(
  run: (attempt: number) => Promise<T>,
  opts: { policy?: RetryPolicy; signal?: AbortSignal; provider?: string; onRetry?: (attempt: number, err: AgentError, delayMs: number) => void } = {},
): Promise<T> {
  const policy = opts.policy ?? DEFAULT_RETRY;
  let lastError: AgentError | undefined;

  for (let attempt = 0; attempt < policy.maxAttempts; attempt += 1) {
    try {
      return await run(attempt);
    } catch (raw) {
      const err = toAgentError(raw, opts.provider);
      lastError = err;
      const isLast = attempt === policy.maxAttempts - 1;
      if (!err.retryable || isLast) throw err;
      // Cancelled while it failed (a stream cut by the abort looks like a network error): do not try again.
      if (opts.signal?.aborted) throw new AgentError("cancelled", "Request was cancelled.");
      const delay = backoffDelay(attempt, policy, err.retryAfter);
      opts.onRetry?.(attempt, err, delay);
      await sleep(delay, opts.signal);
    }
  }
  throw lastError ?? new AgentError("unknown", "Retry loop exited without a result.");
}

/**
 * Turn a non-OK `Response` into a typed `AgentError`, pulling the provider's own
 * message out of the body so the user sees "model X does not exist" rather than
 * "HTTP 404".
 */
/**
 * The provider's own sentence from an error body. OpenAI and Anthropic send `{ error: { message } }`; compatible servers send
 * `{ error: "text" }`, `{ message }` or `{ detail }` (FastAPI). Only text counts: an object there would print as "[object Object]".
 */
function messageOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const b = body as { error?: unknown; message?: unknown; detail?: unknown };
  const error = b.error;
  const candidates = [typeof error === "object" && error !== null ? (error as { message?: unknown }).message : error, b.message, b.detail];
  for (const c of candidates) if (typeof c === "string" && c.trim()) return c;
  return undefined;
}

function isInvalidKey(detail: unknown, message: string): boolean {
  if (/API_KEY_INVALID|API key not valid/i.test(message)) return true;
  const error = typeof detail === "object" && detail !== null ? (detail as { error?: unknown }).error : undefined;
  if (typeof error !== "object" || error === null) return false;
  const e = error as { status?: unknown; details?: unknown };
  if (e.status === "API_KEY_INVALID") return true;
  return Array.isArray(e.details) && e.details.some((d) => typeof d === "object" && d !== null && (d as { reason?: unknown }).reason === "API_KEY_INVALID");
}

export async function errorFromResponse(res: Response, provider: string): Promise<AgentError> {
  const retryAfter = parseRetryAfter(res.headers);
  let detail: unknown;
  let message = `${provider} request failed with ${res.status} ${res.statusText}`.trim();
  try {
    const bodyText = await res.text();
    if (bodyText) {
      try {
        const parsed = JSON.parse(bodyText) as unknown;
        detail = parsed;
        message = messageOf(parsed) ?? message;
      } catch {
        detail = bodyText;
        // A gateway's error page (Cloudflare 502, nginx 500) is HTML: the status line says it better than markup in the chat.
        if (!/^\s*</.test(bodyText)) message = bodyText.slice(0, 500);
      }
    }
  } catch {
    /* body already consumed or unreadable — status alone is enough */
  }

  let kind = kindFromStatus(res.status);
  // Refine: a 400 whose body names the context window is recoverable by
  // compacting, which is a very different action from "your request is invalid".
  if (kind === "invalid-request" && /context.?length|maximum context|too many tokens|reduce the length/i.test(message)) {
    kind = "context-length";
  }
  // Gemini's wording for the same thing: "input token count exceeds the maximum number of tokens allowed".
  if (kind === "invalid-request" && /token count exceeds|exceeds the maximum number of tokens/i.test(message)) kind = "context-length";
  // Gemini sends a bad key as a 400 (`status: INVALID_ARGUMENT`, `details[].reason: API_KEY_INVALID`), not a 401.
  if (kind === "invalid-request" && isInvalidKey(detail, message)) kind = "auth";
  if (/content.?filter|content_policy|safety/i.test(message)) kind = "content-filter";

  return new AgentError(kind, message, { status: res.status, provider, retryAfter, detail });
}
