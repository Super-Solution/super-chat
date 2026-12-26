// Look again when the person comes back, and every so often while they are looking.

export type PageWatch = {
  isVisible: () => boolean;
  /** Calls `back` whenever the person is here again (shown, focused, online, restored). Returns the unsubscribe. */
  onReturn: (back: () => void) => () => void;
};

export type VisiblePollOptions = {
  run: () => void | Promise<void>;
  /** Also run this often while the page is visible. Without it, only on return. */
  everyMs?: number;
  /** A return this soon after the last run does not run again. Default 2000. */
  minGapMs?: number;
  /** Told when `run` fails. Polling goes on. */
  onError?: (error: unknown) => void;
  /** Default: the browser page. Where there is none (a server, React Native) nothing ever runs. */
  page?: PageWatch;
};

const browserPage = (): PageWatch | undefined => {
  if (typeof document === "undefined" || typeof window === "undefined" || !window.addEventListener) return undefined;
  return {
    isVisible: () => document.visibilityState !== "hidden",
    onReturn: (back) => {
      const events: [EventTarget, string][] = [
        [document, "visibilitychange"],
        [window, "focus"],
        [window, "online"],
        // Restored from the back/forward cache: no other event says so.
        [window, "pageshow"],
      ];
      for (const [target, type] of events) target.addEventListener(type, back);
      return () => {
        for (const [target, type] of events) target.removeEventListener(type, back);
      };
    },
  };
};

/**
 * A hidden page runs nothing and keeps no timer, runs never overlap, and it does not run on start (read once yourself).
 * Returns the way to stop.
 */
export function startVisiblePoll(options: VisiblePollOptions): () => void {
  const page = options.page ?? browserPage();
  if (!page) return () => {};
  const minGap = options.minGapMs ?? 2000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let stopped = false;
  let last = -Infinity;

  const disarm = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const arm = () => {
    disarm();
    if (stopped || options.everyMs === undefined || !page.isVisible()) return;
    timer = setTimeout(() => void tick(), options.everyMs);
  };
  const tick = async () => {
    disarm();
    if (stopped || running || !page.isVisible()) return;
    running = true;
    last = Date.now();
    try {
      await options.run();
    } catch (error) {
      options.onError?.(error);
    } finally {
      running = false;
      arm();
    }
  };
  const unsubscribe = page.onReturn(() => {
    if (stopped) return;
    if (!page.isVisible()) disarm();
    else if (Date.now() - last >= minGap) void tick();
    else if (timer === undefined && !running) arm();
  });
  arm();
  return () => {
    stopped = true;
    disarm();
    unsubscribe();
  };
}
