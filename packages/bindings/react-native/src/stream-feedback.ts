import { SUPERCHAT_MOBILE_AGENT_LOADING } from "@supersolutions/super-chat-ui/mobile-agent";

export function schedulePendingPlaceholder(show: () => void, delayMs: number): () => void {
  const timer = setTimeout(show, delayMs);
  return () => clearTimeout(timer);
}

export function scheduleQuietCursor(lastDeltaAt: number, reducedMotion: boolean, blink: () => void): () => void {
  if (reducedMotion) return () => {};
  const remaining = SUPERCHAT_MOBILE_AGENT_LOADING.streamingQuietMs - (Date.now() - lastDeltaAt);
  const timer = setTimeout(blink, Math.max(0, remaining));
  return () => clearTimeout(timer);
}
