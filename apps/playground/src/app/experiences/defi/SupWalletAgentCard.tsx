"use client";

// The renderer for the `supwallet-action` card kind (agent/experiences/defi.ts).
//
// Everything it shows comes from the card: the spec the model sent (and the
// registry validated), the answer recorded on the card, and whether the run
// is still executing the action. The page holds no phase of its own. The one
// piece of local state is the stepper's pace while the execution tool runs,
// which is presentation: the step it lands on is the settled spec.

import { useEffect, useId, useState, useSyncExternalStore } from "react";
import type { Card } from "@supersolutions/super-harness-core";
import { useOptionalAgentClient } from "@supersolutions/super-chat-react";
import type { CardRendererProps } from "@supersolutions/super-chat-ui";
import type { AgentActionKind, SupWalletActionSpec } from "../../../agent/experiences/defi";
import styles from "./defi.module.css";
import { AgentActionIcon } from "./vendor/AgentActionIcon";

const CARD_META: Record<AgentActionKind, { title: string; venue: string; mark: string }> = {
  compose: { title: "Agent combo", venue: "one atomic PTB", mark: "⛓" },
  scallop: { title: "Agent lend", venue: "Scallop · Sup Wallet", mark: "⊕" },
  bluefinPerp: { title: "Agent perp", venue: "Bluefin Pro · agent-signed", mark: "⇆" },
};

/** What the card is showing. Derived, never stored. */
export type SupWalletCardPhase = "proposal" | "executing" | "complete" | "declined" | "stopped" | "expired";

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" aria-hidden="true">
      <path d="m4.5 10.2 3.3 3.3 7.7-7.7" />
    </svg>
  );
}

function AgentIntent({ spec }: { spec: SupWalletActionSpec }) {
  if (spec.action === "compose") {
    return (
      <>
        <p className={styles.agentIntent}>Run 2 actions as one atomic strategy.</p>
        <ol className={styles.agentPlan}>
          <li>Swap {spec.fromValue} into {spec.toValue}</li>
          <li>Supply 35,000 USDC to the approved lending pool</li>
        </ol>
      </>
    );
  }
  if (spec.action === "scallop") {
    return <p className={styles.agentIntent}>Supply <span className={styles.agentChip}>{spec.fromValue}</span> to earn yield in the Scallop vault.</p>;
  }
  return <p className={styles.agentIntent}><span className={styles.agentChip}>LONG</span> <span className={styles.agentChip}>SUI-PERP</span> with <span className={styles.agentChip}>{spec.fromValue} · 5×</span> isolated margin.</p>;
}

const noSubscribe = () => () => {};

/** Whether this client's run is executing the approved action right now. False outside an `AgentProvider`. */
function useExecuting(): boolean {
  const client = useOptionalAgentClient();
  return useSyncExternalStore(
    client ? client.store.subscribe : noSubscribe,
    () => Boolean(client && Object.values(client.store.get().run.pendingTools).some((t) => t.name === "executeAgentAction")),
    () => false,
  );
}

export function phaseOf(spec: SupWalletActionSpec, card: Card, opts: { pending: boolean; executing: boolean }): SupWalletCardPhase {
  if (card.expired) return "expired";
  if (spec.status === "settled") return "complete";
  const answer = card.action;
  if (answer?.type === "cancel" || answer?.type === "dismiss") return "declined";
  if (answer?.type === "confirm") return opts.executing ? "executing" : "stopped";
  // Unanswered: a question only while the run is waiting on it. One reloaded from a saved thread has nobody waiting.
  return opts.pending ? "proposal" : "expired";
}

/** The stepper's position while the action runs: it walks toward the last step and waits there for the receipt. */
function useStepperPace(running: boolean, steps: number): number {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (!running) return;
    setIndex(0);
    const timer = window.setInterval(() => setIndex((i) => Math.min(i + 1, steps - 1)), 650);
    return () => window.clearInterval(timer);
  }, [running, steps]);
  return index;
}

/** The card as it reads once its payload was shed from saved history, or once nobody is waiting on it. */
export function SupWalletExpiredCard({ title }: { title?: string }) {
  return (
    <section className={`${styles.agentCard} ${styles.agentCardExpired}`} aria-label="Expired agent action">
      <header className={styles.agentCardHead}>
        <span className={styles.agentCardIcon} aria-hidden="true">⌛</span>
        <span>
          <h2>{title ?? "Agent action"}</h2>
          <small>Proposal expired</small>
        </span>
      </header>
      <div className={styles.agentCardBody}>
        <p className={styles.agentNote}>This proposal is no longer waiting for an answer, and nothing was submitted from it. Ask again and SupWallet will re-check positions and policy before proposing it.</p>
      </div>
    </section>
  );
}

export function SupWalletActionCardView({ spec, card, respond, answered }: CardRendererProps<SupWalletActionSpec>) {
  const titleId = useId();
  const executing = useExecuting();
  const phase = phaseOf(spec, card, { pending: Boolean(respond) && !answered, executing });
  const stepIndex = useStepperPace(phase === "executing", spec.lifecycle?.length ?? 1);

  if (phase === "expired") return <SupWalletExpiredCard title={typeof spec.title === "string" ? spec.title : undefined} />;

  const meta = CARD_META[spec.action];
  const scene = phase === "complete" ? "settled" : phase === "executing" ? "running" : "preview";
  const action = spec.action === "compose" ? "compound" : spec.action === "scallop" ? "stake" : "perp";

  return (
    <section className={styles.agentCard} aria-labelledby={titleId} data-phase={phase}>
      <header className={styles.agentCardHead}>
        <span className={styles.agentCardIcon} aria-hidden="true">{meta.mark}</span>
        <span>
          <h2 id={titleId}>{meta.title}</h2>
          <small>{meta.venue}</small>
        </span>
      </header>

      <div className={styles.agentCardBody}>
        <AgentActionIcon
          action={action}
          phase={scene}
          side={spec.action === "bluefinPerp" ? "long" : undefined}
          lev={spec.action === "bluefinPerp" ? 5 : undefined}
          combo={spec.action === "compose" ? [
            { label: "ETH→USDC", verb: "swap" },
            { label: "SCALLOP", verb: "in" },
          ] : undefined}
          sponsored
          className={styles.agentActionStage}
        />
        <AgentIntent spec={spec} />

        <div className={styles.agentRows}>
          <div><span>{spec.fromLabel}</span><strong>{spec.fromValue}</strong></div>
          <div><span>{spec.toLabel}</span><strong>{spec.toValue}</strong></div>
          <div><span>{spec.policyLabel}</span><strong>{spec.policyBefore} → {spec.policyAfter}</strong></div>
          <div><span>Guardrail</span><strong>{spec.policyLimit}</strong></div>
        </div>

        {phase === "executing" ? (
          <div className={styles.agentStepper} aria-label="Execution progress" role="status">
            {spec.lifecycle.map((step, index) => (
              <span key={step} data-state={index < stepIndex ? "done" : index === stepIndex ? "now" : "next"}>{step}</span>
            ))}
          </div>
        ) : null}

        {phase === "complete" ? (
          <div className={styles.agentSettled} role="status">
            <span><CheckIcon className={styles.settledCheck} />Transaction confirmed</span>
            <small>{spec.digest}</small>
          </div>
        ) : phase === "proposal" ? (
          <div className={styles.agentDecision}>
            <button
              className={styles.agentRunButton}
              type="button"
              onClick={() => respond?.({ cardId: card.id, callId: card.callId, kind: spec.kind, type: "confirm", value: { confirmed: true, cardId: card.id } })}
            >
              <span>Run with agent</span>
            </button>
            <button
              className={styles.agentDeclineButton}
              type="button"
              onClick={() => respond?.({ cardId: card.id, callId: card.callId, kind: spec.kind, type: "cancel" })}
            >
              Not now
            </button>
          </div>
        ) : phase === "executing" ? (
          <button className={`${styles.agentRunButton} ${styles.agentRunCounting}`} type="button" disabled>
            <i aria-hidden="true" />
            <span>Executing with agent authority…</span>
          </button>
        ) : phase === "declined" ? (
          <p className={styles.agentNote}>You declined. Nothing was submitted.</p>
        ) : (
          <p className={styles.agentNote}>Approved, but the run stopped before it executed. Nothing was submitted.</p>
        )}
      </div>
    </section>
  );
}
