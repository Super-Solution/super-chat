"use client";

// A side panel with several cards, and a bad-answer form behind the thumb.
//
// Everything runs on the demo transport: no model or key. Open two or three cards from the buttons: each
// becomes a tab. Pin the panel and a card that arrives by itself waits as a tab with a mark instead of
// replacing what is being read. Drag the bar between the columns to resize it (arrow keys work too, and a
// double click puts it back); the width and the pin are kept in this browser. "Open as a sheet" shows the
// same panel the way a phone would. Press the down thumb on the answer to see the feedback form.

import { useEffect, useMemo, useState } from "react";
import { AgentClient } from "@supersolutions/super-chat-client";
import { AgentProvider } from "@supersolutions/super-chat-react";
import { assistantMessage, makeCard, userMessage, type Card } from "@supersolutions/super-harness-core";
import {
  BUILTIN_RENDERERS,
  CardRendererProvider,
  ChatPanel,
  ChatPanelProvider,
  ChatPanelResizeHandle,
  ChatPanelSheet,
  Composer,
  Thread,
  useChatPanel,
  type FeedbackFormConfig,
} from "@supersolutions/super-chat-ui";
import { buildContextBuilder, buildProvider, buildTransport, toolRegistry } from "@/agent/setup";
import { CARD_SAMPLES } from "@/agent/card-samples";
import { PanelHeader } from "@/components/Shell";

const FIRST_QUESTION = "Which clauses in this supplier contract carry the most risk?";
const FIRST_ANSWER =
  "## The three clauses to read first\n\n" +
  "1. **Termination** — 90 days' notice, and the supplier may keep the deposit.\n" +
  "2. **Liability cap** — limited to fees paid in the last month.\n" +
  "3. **Data transfer** — no notice period if a sub-processor changes.\n\n" +
  "Open the cards on the right for the sources and the checklist.";

const SOURCES: { id: string; label: string; spec: keyof typeof CARD_SAMPLES }[] = [
  { id: "sources", label: "Sources", spec: "citations" },
  { id: "checklist", label: "Checklist", spec: "checklist" },
  { id: "table", label: "Tickets", spec: "table" },
];

const card = (id: string, name: keyof typeof CARD_SAMPLES): Card => makeCard(CARD_SAMPLES[name]!, undefined, id, "panel");

const FEEDBACK: FeedbackFormConfig = {
  reasons: [
    { key: "wrong", label: "Wrong or made up" },
    { key: "source", label: "Sources do not support it" },
    { key: "missing", label: "Missed what I asked" },
    { key: "style", label: "Hard to read" },
  ],
  share: { label: "The team may read this question and answer", hint: "Left unchecked, only the press is counted." },
};

function Toolbar({ onSheet }: { onSheet: () => void }) {
  const panel = useChatPanel();
  return (
    <div className="panel-demo__bar">
      {SOURCES.map((s) => (
        <button key={s.id} type="button" className="sc-btn sc-btn--sm" onClick={() => panel.open(card(s.id, s.spec))}>
          Open {s.label}
        </button>
      ))}
      <button type="button" className="sc-btn sc-btn--sm sc-btn--ghost" onClick={onSheet}>
        Open as a sheet
      </button>
      <span className="panel-demo__hint">
        {panel.cards.length} tab{panel.cards.length === 1 ? "" : "s"} · {panel.pinned ? "pinned" : "not pinned"} · {Math.round(panel.width)}%
      </span>
    </div>
  );
}

function Layout() {
  const panel = useChatPanel();
  const [sheet, setSheet] = useState(false);
  const showing = panel.card !== null && !sheet;
  return (
    <>
      <Toolbar
        onSheet={() => {
          if (!panel.card) panel.open(card("sources", "citations"));
          setSheet(true);
        }}
      />
      <div className="panel-demo">
        <div className="panel-demo__main">
          <Thread suggestions={[]} feedbackForm={FEEDBACK} onFeedback={(_message, _value, detail) => void detail} />
          <Composer />
        </div>
        {showing ? (
          <>
            <ChatPanelResizeHandle />
            <aside className="panel-demo__side" style={{ width: `${panel.width}%` }}>
              <ChatPanel />
            </aside>
          </>
        ) : null}
      </div>
      <ChatPanelSheet
        open={sheet && panel.card !== null}
        onClose={() => {
          setSheet(false);
          panel.close();
        }}
      >
        <ChatPanel />
      </ChatPanelSheet>
    </>
  );
}

export default function PanelDemo() {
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
      <PanelHeader title="Side panel with tabs & feedback form">
        Open two or three cards: each is a tab. Pin the panel to keep what you are reading, drag the bar to resize, or open it as a sheet. Press the
        down thumb on the answer for the feedback form.
      </PanelHeader>
      <AgentProvider client={client}>
        <CardRendererProvider renderers={BUILTIN_RENDERERS}>
          <ChatPanelProvider tabs autoOpen storageKey="superchat.playground.panel">
            <Layout />
          </ChatPanelProvider>
        </CardRendererProvider>
      </AgentProvider>
    </div>
  );
}
