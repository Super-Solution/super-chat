/**
 * Wraps an async read so only the newest call's answer is kept: a slow earlier call that resolves after a later one
 * (a list fetched before a delete, answered after it) must not put its stale result back. An older call resolves
 * with `undefined`.
 */
export function newestOnly<A extends unknown[], T>(read: (...args: A) => Promise<T>): (...args: A) => Promise<T | undefined> {
  let latest = 0;
  return async (...args) => {
    const mine = ++latest;
    const value = await read(...args);
    return mine === latest ? value : undefined;
  };
}
