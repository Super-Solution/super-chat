// Keeping a request under a provider's message limit.
//
// Some endpoints refuse a request with more than N messages (Super Router: 100, "Array must contain at most 100
// element(s)"). A tool loop reaches that long before it reaches the token limit, because the OpenAI chat wire format
// turns EVERY tool result into a message of its own: one step that called four tools is five messages. The context
// builder counts tokens, not messages, and a run builds it once, so the cut has to be made on the request itself,
// every time one is sent (`withMessageLimit`, or `maxMessages` on a provider profile).

import type { Message } from "../content/types.js";

/**
 * How many wire messages one of ours becomes on a chat-style endpoint: its own text/tool-call/image message when it
 * has one, plus one per tool result. A message with nothing to send vanishes. A host whose endpoint merges tool
 * results into one message (Anthropic) passes its own `count`; this one then over-counts, which is the safe side.
 */
export function wireMessageCount(m: Message): number {
  const results = m.parts.filter((p) => p.type === "tool-result").length;
  if (m.role === "tool") return results;
  const own = m.parts.some((p) => (p.type === "text" && p.text !== "") || p.type === "tool-call" || p.type === "image");
  return (own ? 1 : 0) + results;
}

export type FitToMessageLimitOptions = {
  /** Counts one message. Default `wireMessageCount`. */
  count?: (m: Message) => number;
  /** The message that must stay wherever the cut falls (normally the person's question). It is counted. */
  keep?: Message;
};

/**
 * The messages that fit in `limit` wire messages: the oldest are left out, `keep` stays, and what is kept never
 * begins with a tool answer whose step was cut. The very same array when everything fits.
 */
export function fitToMessageLimit(messages: readonly Message[], limit: number, options: FitToMessageLimitOptions = {}): readonly Message[] {
  const count = options.count ?? wireMessageCount;
  const total = messages.reduce((n, m) => n + count(m), 0);
  if (total <= limit) return messages;
  const keep = options.keep === undefined ? -1 : messages.indexOf(options.keep);
  let used = keep >= 0 ? count(messages[keep]!) : 0;
  let cut = messages.length;
  // From the newest back, taking what fits beside the pinned message.
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (i === keep) continue;
    const size = count(messages[i]!);
    if (used + size > limit) break;
    used += size;
    cut = i;
  }
  while (cut < messages.length && messages[cut]!.role === "tool") cut += 1;
  return messages.filter((_, i) => i === keep || i >= cut);
}

/** The last message the person wrote, or undefined: the question a long run must not lose. */
export function lastUserMessage(messages: readonly Message[]): Message | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i]!.role === "user") return messages[i];
  return undefined;
}
