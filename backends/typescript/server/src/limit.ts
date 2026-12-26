// A sliding-window call limit. In memory, so each server instance counts for itself: with several
// instances behind a balancer, pass a `RateLimit` over a shared counter instead.

/** How long `key` must wait before its next call, in ms. 0 means go, and the call is counted. */
export type RateLimit = (key: string) => number | Promise<number>;

export function createRateLimiter(options: { max?: number; windowMs?: number; maxKeys?: number; now?: () => number } = {}): RateLimit {
  const max = options.max ?? 60;
  const windowMs = options.windowMs ?? 60_000;
  const maxKeys = options.maxKeys ?? 10_000;
  const now = options.now ?? Date.now;
  if (!(max >= 1) || !(windowMs > 0)) throw new RangeError("A rate limit needs max >= 1 and windowMs > 0.");
  const calls = new Map<string, number[]>();

  return (key) => {
    const at = now();
    const recent = (calls.get(key) ?? []).filter((t) => t > at - windowMs);
    // Re-inserted, so the map's first key is always the one unused the longest.
    calls.delete(key);
    calls.set(key, recent);
    if (calls.size > maxKeys) calls.delete(calls.keys().next().value!);
    if (recent.length >= max) return recent[0]! + windowMs - at;
    recent.push(at);
    return 0;
  };
}
