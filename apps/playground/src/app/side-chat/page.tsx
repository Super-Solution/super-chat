"use client";

// Selecting words in the conversation: "Add to chat" and "Ask in side chat".
//
// Everything runs on the demo transport, so no model or key is needed. The first answer is already in the
// thread: select words in it and the bar appears. "Add to chat" puts the words above the composer as a chip
// that rides with the next message; "Ask in side chat" opens a second conversation beside this one with the
// words attached, and nothing said there lands in the main thread.

import { useEffect, useMemo } from "react";
import { AgentClient } from "@supersolutions/super-chat-client";
import { AgentProvider } from "@supersolutions/super-chat-react";
import { assistantMessage, userMessage } from "@supersolutions/super-harness-core";
import {
  BUILTIN_RENDERERS,
  CardRendererProvider,
  Composer,
  ContextClipProvider,
  SelectionActions,
  SideChat,
  SideChatProvider,
  Thread,
  useSideChat,
} from "@supersolutions/super-chat-ui";
import { buildContextBuilder, buildProvider, buildTransport, toolRegistry } from "@/agent/setup";
import { PanelHeader } from "@/components/Shell";

const FIRST_QUESTION = "Roll out the new billing flow — what should I watch?";
const FIRST_ANSWER =
  "## Rolling out the new billing flow\n\n" +
  "Short version: **ship it behind a flag, watch three numbers for a week, then remove the flag.** " +
  "Nothing here is irreversible until the last step.\n\n" +
  "### What to watch\n\n" +
  "- **Checkout success rate**: healthy above 98.5%, alarm below 97%.\n" +
  "- **Invoice generation p95**: healthy under 800 ms, alarm over 2 s.\n" +
  "- **Support tickets tagged `billing`**: healthy under 40 a day, alarm over 90.\n\n" +
  "If any alarm line is crossed, switch the flag off first and investigate second. The rollback is one command and takes effect for new sessions immediately.";

function Layout() {
  const side = useSideChat();
  return (
    <div className="sidechat-demo" data-side-open={side.isOpen ? "" : undefined}>
      <div className="sidechat-demo__main">
        <Thread suggestions={[]} />
        <Composer />
      </div>
      {side.isOpen ? (
        <aside className="sidechat-demo__side" aria-label="Side chat">
          <SideChat />
        </aside>
      ) : null}
      <SelectionActions />
    </div>
  );
}

export default function SideChatPanel() {
  const client = useMemo(
    () =>
      new AgentClient({
        provider: buildProvider(buildTransport("demo"), "demo"),
        model: "demo",
        contextBuilder: buildContextBuilder(),
        tools: toolRegistry,
        toolResolution: { presets: [] },
        mode: "stream",
        initialMessages: [userMessage(FIRST_QUESTION, "m-user-1"), assistantMessage(FIRST_ANSWER, "m-assistant-1")],
      }),
    [],
  );
  useEffect(() => () => client.stop(), [client]);

  return (
    <div className="dev__page">
      <PanelHeader title="Selection actions & side chat">
        Select words in the answer. “Add to chat” puts them above the composer and sends them with your next message; “Ask in side chat” opens a
        second conversation beside this one, with the words attached.
      </PanelHeader>
      <AgentProvider client={client}>
        <CardRendererProvider renderers={BUILTIN_RENDERERS}>
          <ContextClipProvider>
            <SideChatProvider>
              <Layout />
            </SideChatProvider>
          </ContextClipProvider>
        </CardRendererProvider>
      </AgentProvider>
    </div>
  );
}
