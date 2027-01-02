"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { quotesOf, type Card, type DocumentQuoteRef, type Message } from "@supersolutions/super-harness-core";
import { useAgentState, useCardAction } from "@supersolutions/super-chat-react";
import { CardRenderer } from "@supersolutions/super-chat-ui";
import { playgroundPath } from "@/agent/deployment";
import { EXPERIENCE_PROVIDER_LABEL, type ExperienceAgent } from "@/agent/experiences/agent";
import {
  activityOf,
  cardsOfMessage,
  inspectRun,
  turnBlocks,
  userTextOf,
  type RunInspection,
  type TurnBlock,
} from "@/agent/experiences/inspect";
import styles from "./experience.module.css";

export type ExperienceId = "legal" | "companion" | "defi";

const EXPERIENCES: { id: ExperienceId; label: string; href: string }[] = [
  { id: "legal", label: "Legal", href: "/experiences/legal" },
  { id: "companion", label: "Companion", href: "/experiences/companion" },
  { id: "defi", label: "SupWallet", href: "/experiences/defi" },
];

export function ExperienceBar({ current }: { current: ExperienceId }) {
  return (
    <header className={styles.bar}>
      <Link className={styles.brand} href="/" aria-label="Super Chat home">
        {/* The Super Chat mark: one speech bubble cut into three layers on a 28 degree shear. */}
        <svg className={styles.logo} viewBox="2 -58 104 174" height={26} aria-hidden="true">
          <g transform="skewY(-28)">
            <path fill="currentColor" d="M21 0H87Q100 0 100 13V23Q100 26 97 26H11Q8 26 8 23V13Q8 0 21 0Z" />
            <path fill="#8469ff" d="M11 33H97Q100 33 100 36V56Q100 59 97 59H11Q8 59 8 56V36Q8 33 11 33Z" />
            <path fill="currentColor" d="M11 66H97Q100 66 100 69V79Q100 92 87 92H44L8 116V69Q8 66 11 66Z" />
          </g>
        </svg>
        <span>Super Chat</span>
      </Link>
      <nav className={styles.switcher} aria-label="Experience demos">
        {EXPERIENCES.map((experience) => (
          <Link
            key={experience.id}
            href={experience.href}
            className={experience.id === current ? styles.active : undefined}
            aria-current={experience.id === current ? "page" : undefined}
          >
            {experience.label}
          </Link>
        ))}
      </nav>
      <div className={styles.context}>
        <Link className={styles.byok} href={playgroundPath("/run")}>Open playground</Link>
      </div>
    </header>
  );
}

// ── the agent behind a page ──────────────────────────────────────────────────

/** One agent for the life of the page. Stopped on unmount, so a run cannot outlive the page it writes to. */
export function useExperienceAgent<A extends ExperienceAgent>(create: () => A): A {
  const [agent] = useState(create);
  useEffect(() => () => agent.client.stop(), [agent]);
  return agent;
}

/** The current run, read back from run state and metering records. Needs the agent's `AgentProvider` above. */
export function useRunInspection(agent: ExperienceAgent): RunInspection {
  const run = useAgentState((s) => s.run);
  const records = useSyncExternalStore(agent.meter.subscribe, agent.meter.list, agent.meter.list);
  return useMemo(() => inspectRun(run, records), [run, records]);
}

export type ConversationTurn = {
  id: string;
  user: Message;
  text: string;
  quotes: DocumentQuoteRef[];
  /** The reply, committed or still arriving. Absent until the run produces something. */
  reply?: { blocks: TurnBlock[]; live: boolean };
};

/**
 * The thread as a page draws it: each person's message and the reply under it, with the live run
 * standing in for the reply that has not been committed yet.
 */
export function useConversation(): {
  turns: ConversationTurn[];
  status: string;
  running: boolean;
  activity: { tool?: string; label?: string };
  error: unknown;
} {
  const messages = useAgentState((s) => s.messages);
  const run = useAgentState((s) => s.run);
  const status = useAgentState((s) => s.status);
  const error = useAgentState((s) => s.error);
  const turns = useMemo(() => {
    const out: ConversationTurn[] = [];
    for (const m of messages) {
      if (m.role === "user") out.push({ id: m.id, user: m, text: userTextOf(m), quotes: quotesOf(m.metadata) });
      else if (m.role === "assistant" && out.length) {
        const last = out[out.length - 1]!;
        last.reply = { blocks: turnBlocks(m.parts, cardsOfMessage(m)), live: false };
      }
    }
    // A reply not committed yet is the live run's (also for the moment between run-finish and commit).
    const last = out.at(-1);
    if (last && !last.reply && (run.parts.length || run.cards.length)) {
      last.reply = { blocks: turnBlocks(run.parts, run.cards), live: status === "running" || status === "awaiting-user" };
    }
    return out;
  }, [messages, run.parts, run.cards, status]);
  return {
    turns,
    status,
    running: status === "running" || status === "awaiting-user",
    activity: activityOf(run),
    error: status === "error" ? error : undefined,
  };
}

/**
 * One card of a turn, through the kit's `CardRenderer` and so through the renderers registered with
 * `CardRendererProvider`. Only the card the run is waiting on gets `respond`. `expired` draws a card
 * whose payload was shed from saved history in the page's own look; the kit's generic line otherwise.
 */
export function ExperienceCard({ card, expired }: { card: Card; expired?: (card: Card) => ReactNode }) {
  const { pending, respond } = useCardAction();
  if (card.expired && expired) return <>{expired(card)}</>;
  return pending?.id === card.id
    ? <CardRenderer card={card} respond={respond} />
    : <CardRenderer card={card} answered={Boolean(card.action)} />;
}

/** A short line for a failed run. */
export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message ? `The run failed: ${message}` : "The run failed.";
}

// ── the Inspect drawer ───────────────────────────────────────────────────────

const dash = "—";
const list = (items: readonly string[]) => (items.length ? items.join(" · ") : dash);
const tokens = (n: number | null) => (n == null ? dash : n.toLocaleString());
const seconds = (ms: number | null) => (ms == null ? dash : `${(ms / 1000).toFixed(1)}s`);

/**
 * What the last run did, from its own events and metering records: the skill
 * the context builder loaded, the tools called and offered, the cards
 * produced, and what each provider call was metered at.
 */
export function FrameworkXray({ inspection, children }: { inspection: RunInspection; children?: ReactNode }) {
  const i = inspection;
  const total = i.inputTokens == null && i.outputTokens == null ? null : (i.inputTokens ?? 0) + (i.outputTokens ?? 0);
  const live = i.status === "running" || i.status === "awaiting-user";

  return (
    <details className={styles.xray} data-testid="inspect-run">
      <summary>
        <span className={styles.inspectTitle}>Inspect run</span>
        <span className={styles.inspectMeter}>
          {i.status === "idle" ? "no run yet" : `${i.steps} step${i.steps === 1 ? "" : "s"} · ${total == null ? dash : total.toLocaleString()} tokens`}
        </span>
        <i className={styles.disclosure} aria-hidden="true" />
      </summary>

      <div className={styles.xrayBody} aria-label="SuperChat run inspector">
        <p className={styles.inspectRoute} title={EXPERIENCE_PROVIDER_LABEL}>
          {i.provider ?? "demo"} / {i.model ?? dash}
        </p>
        <dl className={styles.trace}>
          <div><dt>Status</dt><dd>{i.status === "awaiting-user" ? "waiting for you" : i.status}</dd></div>
          <div><dt>Skill</dt><dd>{list(i.skills)}</dd></div>
          <div><dt>Tools called</dt><dd>{list(i.toolsCalled)}</dd></div>
          <div><dt>Offered</dt><dd>{i.toolsExposed.length ? `${i.toolsExposed.length} tools` : dash}</dd></div>
          <div><dt>Content</dt><dd>{list(i.content)}</dd></div>
          <div><dt>Card</dt><dd>{i.cards.length ? i.cards.map((c) => <code key={c}>{c} </code>) : dash}</dd></div>
        </dl>

        <section className={styles.receipt} aria-label="Metering receipt">
          <div className={styles.receiptTitle}>
            <h3>Metering</h3>
            <span>{live ? `${seconds(i.durationMs)} so far` : seconds(i.durationMs)}</span>
          </div>
          <div className={styles.meterGrid}>
            <span><b>{tokens(i.inputTokens)}</b> input</span>
            <span><b>{tokens(i.outputTokens)}</b> output</span>
            <span><b>{i.providerCalls}</b> provider calls</span>
            <span><b>{i.usageSource ?? dash}</b> usage source</span>
          </div>
          <p className={styles.meterNote}>
            From this run&apos;s metering records. The scripted transport reports usage estimated from the request it was
            sent, so the figures grow with the conversation the way a bill would.
          </p>
        </section>

        <details className={styles.paymentPreview}>
          <summary><strong>x402 preview</strong><span>illustrative</span></summary>
          <ol>
            <li><i />402 request</li>
            <li><i />authorize cap</li>
            <li><i />settle usage</li>
          </ol>
          <p>No wallet or settlement in this demo.</p>
        </details>

        {children ? <div className={styles.extension}>{children}</div> : null}
      </div>
    </details>
  );
}

/** The blinking caret at the end of text that is still streaming. */
export function StreamCaret() {
  return <i className={styles.streamCaret} aria-hidden="true" />;
}
