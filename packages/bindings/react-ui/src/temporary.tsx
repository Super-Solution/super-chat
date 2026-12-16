"use client";

// Temporary chat, drawn: a switch for the composer bar or a header, and the line that says what the
// mode means while it is on. The state is the client's (`AgentClient.setTemporary`, read through
// `useTemporaryChat`); turning it on or off in a thread with messages starts a new thread.

import { useTemporaryChat } from "@supersolutions/super-chat-react";
import { useLabels } from "./labels.js";

/** A dashed circle: here now, not kept. */
function TemporaryIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray="2.4 2.2">
      <circle cx="8" cy="8" r="5.75" />
    </svg>
  );
}

/** The temporary-chat switch, as a pressed/unpressed chip. */
export function TemporaryChatToggle({ className }: { className?: string }) {
  const labels = useLabels();
  const { temporary, setTemporary } = useTemporaryChat();
  return (
    <button
      type="button"
      className={`sc-toggle sc-temporary-toggle${temporary ? " sc-toggle--on" : ""}${className ? ` ${className}` : ""}`}
      aria-pressed={temporary}
      onClick={() => setTemporary(!temporary)}
    >
      <TemporaryIcon />
      {labels.temporaryChat}
    </button>
  );
}

/** What a temporary chat means, shown while one is open. Nothing otherwise. */
export function TemporaryChatNotice({ className }: { className?: string }) {
  const labels = useLabels();
  const { temporary, persisted } = useTemporaryChat();
  if (!temporary) return null;
  return (
    <p className={`sc-temporary-note${className ? ` ${className}` : ""}`} role="status">
      <TemporaryIcon />
      <span>{labels.temporaryChatNote(persisted)}</span>
    </p>
  );
}
