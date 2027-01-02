"use client";

// The thread list: search, pin, rename, delete, and statuses that are data.
//
// Everything runs on the demo transport and an in-memory thread store seeded below: no model, no key. The list offers the
// kit's own statuses (running, unread, archived) and three the host adds here (Waiting for client, In review, Done) plus one
// derived by a rule of the host's (Stale: nothing said for over a week). Open the row menu to pin, rename, give a
// status or delete; narrow the list with the chips; switch the grouping. Send a message in the open thread and the
// row shows it running, then it settles. Opening another thread while a reply is on its way is not supported by the
// demo transport, so the unread dot is shown on a seeded thread instead.

import { useEffect, useMemo, useState } from "react";
import { AgentClient } from "@supersolutions/super-chat-client";
import { AgentProvider } from "@supersolutions/super-chat-react";
import { assistantMessage, createMemoryThreadStore, threadSnapshot, userMessage, type ThreadStatus } from "@supersolutions/super-harness-core";
import { BUILTIN_RENDERERS, CardRendererProvider, Composer, Thread, ThreadList } from "@supersolutions/super-chat-ui";
import { buildContextBuilder, buildProvider, buildTransport, toolRegistry } from "@/agent/setup";
import { PanelHeader } from "@/components/Shell";

const DAY = 86_400_000;

/** The host's own statuses: two the person picks, one more, and one computed from the thread. */
const STATUSES: ThreadStatus[] = [
  { id: "waiting", label: "Waiting for client", tone: "warning" },
  { id: "review", label: "In review", tone: "info" },
  { id: "done", label: "Done", tone: "success" },
  { id: "stale", label: "Stale", tone: "neutral", kind: "derived", test: (t, ctx) => (ctx.now ?? Date.now()) - t.updatedAt > 7 * DAY && !t.status },
];

const SEEDS: { id: string; question: string; answer: string; ageDays: number; over?: Record<string, unknown> }[] = [
  { id: "s1", question: "Which clauses in the supplier contract carry the most risk?", answer: "Termination, the liability cap and the data transfer clause.", ageDays: 0.02, over: { pinnedAt: 3 } },
  { id: "s2", question: "Draft a reply to the landlord about the deposit", answer: "Here is a short reply that cites the lease clause.", ageDays: 0.1, over: { status: "waiting" } },
  { id: "s3", question: "Summarise the board minutes from March", answer: "Five decisions were recorded; two need follow-up.", ageDays: 0.2, over: { unread: true } },
  { id: "s4", question: "Compare the two NDA drafts", answer: "The second draft narrows the definition of confidential information.", ageDays: 1.2, over: { status: "review" } },
  { id: "s5", question: "What is the notice period for terminating the lease?", answer: "Ninety days, in writing.", ageDays: 3 },
  { id: "s6", question: "List the open items for the audit", answer: "Seven items, three overdue.", ageDays: 12 },
  { id: "s7", question: "Old onboarding checklist", answer: "Archived after the hire started.", ageDays: 40, over: { status: "archived" } },
  { id: "s8", question: "Translate the privacy notice into Japanese", answer: "Done; the legal terms are kept in English in brackets.", ageDays: 45, over: { status: "done" } },
];

function seeded() {
  const store = createMemoryThreadStore();
  const now = Date.now();
  for (const s of SEEDS) {
    const t = threadSnapshot(s.id, [userMessage(s.question, `${s.id}-u`), { ...assistantMessage(s.answer, `${s.id}-a`), parentId: `${s.id}-u` }]);
    const updatedAt = now - s.ageDays * DAY;
    const { unread, ...rest } = (s.over ?? {}) as { unread?: boolean };
    void store.save({ ...t, meta: { ...t.meta, ...rest, createdAt: updatedAt - 1000, updatedAt, readAt: unread ? updatedAt - 1000 : updatedAt } as typeof t.meta });
  }
  return store;
}

export default function ThreadsDemo() {
  const [groupBy, setGroupBy] = useState<"date" | "status" | "none">("date");
  const client = useMemo(
    () =>
      new AgentClient({
        provider: buildProvider(buildTransport("demo"), "demo"),
        model: "demo",
        contextBuilder: buildContextBuilder(),
        tools: toolRegistry,
        toolResolution: { presets: [] },
        mode: "stream",
        threadStore: seeded(),
      }),
    [],
  );
  useEffect(() => () => client.stop(), [client]);

  return (
    <div className="dev__page">
      <PanelHeader title="Thread list with statuses">
        Pin, rename, delete or give a status from the row menu. Waiting, In review and Done are the host's own statuses; Stale is computed. The chips
        narrow the list; Archived is hidden until you ask for it.
      </PanelHeader>
      <div className="panel-demo__bar">
        {(["date", "status", "none"] as const).map((g) => (
          <button key={g} type="button" className="sc-btn sc-btn--sm" aria-pressed={groupBy === g} onClick={() => setGroupBy(g)}>
            Group by {g}
          </button>
        ))}
      </div>
      <AgentProvider client={client}>
        <CardRendererProvider renderers={BUILTIN_RENDERERS}>
          <div className="threads-demo">
            <aside className="threads-demo__side">
              <ThreadList statuses={STATUSES} groupBy={groupBy} />
            </aside>
            <div className="threads-demo__main">
              <Thread suggestions={[]} />
              <Composer />
            </div>
          </div>
        </CardRendererProvider>
      </AgentProvider>
    </div>
  );
}
