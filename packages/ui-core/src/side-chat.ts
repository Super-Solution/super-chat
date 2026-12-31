// A side conversation runs on a client of its own, made from the main one's settings.

/** The main client's configuration, for a thread of its own: nothing carried over, nothing saved. */
export function sideChatConfigFrom<Config extends { threadStore?: unknown; initialMessages?: unknown; initialHeadId?: unknown; threadId?: unknown }>(main: { getConfig(): Config }): Omit<Config, "threadStore" | "initialMessages" | "initialHeadId" | "threadId"> {
  const { threadStore: _store, initialMessages: _messages, initialHeadId: _head, threadId: _id, ...rest } = main.getConfig();
  return rest;
}
