export type ThreadRecovery = {
  /** Subscribe to host availability signals, such as foregrounding or restored connectivity. */
  subscribe: (onAvailable: () => void) => () => void;
  /** Confirm the server has a live turn. The host can refresh its saved history before returning true. */
  shouldResume: (threadId: string, signal: AbortSignal) => boolean | Promise<boolean>;
  onError?: (error: unknown) => void;
};

type RecoveryClient = {
  readonly isRunning: boolean;
  getConfig: () => { runner?: unknown };
  store: { get: () => { id: string; run: { finishReason?: string } } };
  resume: () => Promise<void>;
};

/** Resume a detached server turn. An active runner owns its own network recovery and replay. */
export function subscribeToRecovery(client: RecoveryClient, recovery: ThreadRecovery): () => void {
  const lifetime = new AbortController();
  let checking = false;
  const eligible = () => !lifetime.signal.aborted && !client.isRunning &&
    Boolean(client.getConfig().runner) && client.store.get().run.finishReason !== "cancelled";
  const unsubscribe = recovery.subscribe(() => {
    if (checking || !eligible()) return;
    checking = true;
    const threadId = client.store.get().id;
    void (async () => {
      try {
        if (await recovery.shouldResume(threadId, lifetime.signal) && eligible() && client.store.get().id === threadId) {
          await client.resume();
        }
      } catch (error) {
        if (!lifetime.signal.aborted && client.store.get().id === threadId) recovery.onError?.(error);
      } finally {
        checking = false;
      }
    })();
  });
  return () => {
    lifetime.abort();
    unsubscribe();
  };
}
