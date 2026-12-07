export type ThreadRecovery = {
  /** Subscribe to host availability signals, such as restored connectivity. */
  subscribe?: (onAvailable: () => void) => () => void;
  /** Check whether to follow the existing server turn. Return false only when it is safe to rerun. */
  shouldResume: (threadId: string, signal: AbortSignal) => boolean | Promise<boolean>;
  onError?: (error: unknown) => void;
};

type RecoveryClient = {
  readonly isRunning: boolean;
  getConfig: () => { runner?: unknown };
  store: { get: () => { id: string; headId: string | null; status: string; run: { finishReason?: string } } };
  resume: () => Promise<void>;
  regenerate: () => Promise<void>;
};

type Probe = {
  threadId: string;
  headId: string | null;
  controller: AbortController;
  retry: boolean;
  done: Promise<void>;
};

/** Share a probe between availability signals and Retry. A live runner owns its reconnection. */
export function subscribeToRecovery(client: RecoveryClient, recovery: ThreadRecovery) {
  let disposed = false;
  let pending: Probe | undefined;

  const check = (retry: boolean) => {
    const { id: threadId, headId, run } = client.store.get();
    const canResume = Boolean(client.getConfig().runner) && run.finishReason !== "cancelled";
    if (disposed || client.isRunning || (!retry && !canResume)) return Promise.resolve();
    if (pending?.threadId === threadId && pending.headId === headId) {
      pending.retry ||= retry;
      return pending.done;
    }

    pending?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    const isCurrent = () => !signal.aborted && client.store.get().id === threadId;
    const probe: Probe = { threadId, headId, controller, retry, done: Promise.resolve() };
    pending = probe;
    probe.done = probe.done.then(async () => {
      try {
        if (!isCurrent() || client.isRunning) return;
        const live = canResume && await recovery.shouldResume(threadId, signal);
        if (!isCurrent() || client.isRunning) return;
        const current = client.store.get();
        // A host may hydrate saved history before confirming a live run. A new local turn must win over the old probe.
        if ((headId !== current.headId || run !== current.run) && (!live || current.status !== "idle")) return;
        if (live) await client.resume();
        else if (probe.retry) await client.regenerate();
      } catch (error) {
        if (isCurrent()) recovery.onError?.(error);
      } finally {
        if (pending === probe) pending = undefined;
      }
    });
    return probe.done;
  };

  const available = () => { void check(false); };
  const unsubscribe = recovery.subscribe?.(available);
  return {
    available,
    retry: () => check(true),
    dispose() {
      disposed = true;
      pending?.controller.abort();
      unsubscribe?.();
    },
  };
}
