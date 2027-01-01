"use client";

import { useEffect, useRef, useState } from "react";
import { createLocalThreadStore } from "@supersolutions/super-harness-core";
import { AgentProvider, useAgentClient } from "@supersolutions/super-chat-react";
import {
  BUILTIN_RENDERERS,
  CardRendererProvider,
  CardSkeleton,
  ThinkingState,
  useComposer,
  type CardRendererMap,
} from "@supersolutions/super-chat-ui";
import {
  ExperienceBar,
  ExperienceCard,
  FrameworkXray,
  StreamCaret,
  errorText,
  useConversation,
  useExperienceAgent,
  useRunInspection,
} from "@/components/experience";
import { EXPERIENCE_MODELS, type ExperienceAgent } from "@/agent/experiences/agent";
import { AGENT_ACTIONS, SUPWALLET_ACTION_KIND, createSupWalletAgent, type AgentActionKind } from "@/agent/experiences/defi";
import { SupWalletActionCardView, SupWalletExpiredCard } from "./SupWalletAgentCard";
import styles from "./defi.module.css";

/** Built-ins plus SupWallet's own kind, registered the way any host registers one. */
const RENDERERS: CardRendererMap = { ...BUILTIN_RENDERERS, [SUPWALLET_ACTION_KIND]: SupWalletActionCardView as CardRendererMap[string] };

/** Saved per tab origin, so a reload reopens the conversation (and an unanswered proposal reads as expired). */
const THREADS = createLocalThreadStore("superchat:experience:defi");

function ResetIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M4.6 7.2A6 6 0 1 1 4.2 12M4.6 7.2V3.8m0 3.4H8" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="m7 5 7 5-7 5V5Z" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <rect x="6" y="6" width="8" height="8" rx="1" />
    </svg>
  );
}

function WalletMark() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <rect x="4" y="6" width="24" height="20" rx="3" />
      <path d="M4 11h24M21 16h7v6h-7a3 3 0 0 1 0-6Z" />
    </svg>
  );
}

export default function DefiExperiencePage() {
  const agent = useExperienceAgent(() => createSupWalletAgent({ threadStore: THREADS }));
  return (
    <AgentProvider client={agent.client}>
      <CardRendererProvider renderers={RENDERERS} registry={agent.cards}>
        <SupWallet agent={agent} />
      </CardRendererProvider>
    </AgentProvider>
  );
}

function SupWallet({ agent }: { agent: ExperienceAgent }) {
  const client = useAgentClient();
  const { turns, status, running, activity, error } = useConversation();
  const inspection = useRunInspection(agent);
  const composer = useComposer();
  const [model, setModel] = useState(client.getConfig().model);
  const threadEnd = useRef<HTMLDivElement | null>(null);

  // Reopen the last conversation saved in this browser.
  useEffect(() => {
    let cancelled = false;
    void THREADS.list().then((threads) => {
      const latest = [...threads].sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (!cancelled && latest && !client.isRunning && client.store.get().messages.length === 0) void client.openThread(latest.id);
    });
    return () => {
      cancelled = true;
    };
  }, [client]);

  const lastReply = turns.at(-1)?.reply;
  const blockCount = turns.reduce((n, t) => n + 1 + (t.reply?.blocks.length ?? 0), 0);
  useEffect(() => {
    if (!turns.length) return;
    threadEnd.current?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      block: "nearest",
    });
  }, [blockCount, status, turns.length]);

  const start = (kind: AgentActionKind) => {
    if (!client.isRunning) void client.send(AGENT_ACTIONS[kind].intent);
  };
  const newConversation = () => {
    client.newThread();
  };
  const pickModel = (next: string) => {
    client.configure({ model: next });
    setModel(next);
  };

  const hasProposal = Boolean(lastReply?.blocks.some((b) => b.type === "card"));
  const headerStatus =
    status === "awaiting-user" ? "Waiting for your approval"
    : running ? activity.label ? `${activity.label}…` : "Responding…"
    : status === "error" ? "Run failed"
    : "Ready";

  return (
    <div className={styles.page}>
      <ExperienceBar current="defi" />
      <section className={styles.app} aria-label="SupWallet agent chat">
        <aside className={styles.sidebar}>
          <div className={styles.sidebarBrand}><span className={styles.walletMark}><WalletMark /></span><div><strong>SupWallet</strong><span>Policy agent</span></div></div>
          <button className={styles.newChat} type="button" onClick={newConversation} disabled={running}>New conversation</button>
          <nav aria-label="Recent SupWallet conversations">
            <strong>Recent</strong>
            <button className={styles.activeThread} type="button">Treasury rebalance</button>
            <button type="button">Lending policy</button>
            <button type="button">Perp risk review</button>
          </nav>
          <p>Simulation only. Nothing is signed.</p>
        </aside>

        <section className={styles.chatShell}>
          <header className={styles.chatHeader}>
            <div><span className={styles.agentMark} aria-hidden="true"><i /><i /><i /></span><span><strong>SupWallet agent</strong><small>{headerStatus}</small></span></div>
            {turns.length ? <button type="button" onClick={newConversation} disabled={running}><ResetIcon /> New chat</button> : null}
          </header>

          <div className={styles.thread}>
            <div className={styles.threadInner}>
              <article className={styles.assistantTurn}>
                <span className={styles.agentMark} aria-hidden="true"><i /><i /><i /></span>
                <div className={styles.messageBody}>
                  <strong>SupWallet agent</strong>
                  <p>Tell me the outcome you want. I’ll turn policy, positions, and execution authority into a reviewable run.</p>
                </div>
              </article>

              {!turns.length ? (
                <div className={styles.prompts} aria-label="SupWallet card demos">
                  {(Object.keys(AGENT_ACTIONS) as AgentActionKind[]).map((kind) => (
                    <button key={kind} type="button" onClick={() => start(kind)}>
                      {AGENT_ACTIONS[kind].menu}<span>{AGENT_ACTIONS[kind].intent}</span>
                    </button>
                  ))}
                </div>
              ) : (
                turns.map((turn, index) => {
                  const isLast = index === turns.length - 1;
                  const reply = turn.reply;
                  const thinking = isLast && status === "running" && !(reply?.blocks.some((b) => b.type === "card"));
                  return (
                    <div key={turn.id}>
                      <article className={styles.userTurn}><p>{turn.text}</p></article>
                      {reply || thinking ? (
                        <article className={styles.assistantTurn}>
                          <span className={styles.agentMark} aria-hidden="true"><i /><i /><i /></span>
                          <div className={styles.messageBody}>
                            <strong>SupWallet agent</strong>
                            {reply?.blocks.map((block, i) =>
                              block.type === "text" ? (
                                <p key={block.key}>{block.text}{reply.live && i === reply.blocks.length - 1 ? <StreamCaret /> : null}</p>
                              ) : (
                                <ExperienceCard key={block.key} card={block.card} expired={(card) => <SupWalletExpiredCard title={(card.spec as { title?: string }).title} />} />
                              ),
                            )}
                            {thinking ? (
                              <>
                                <div className={styles.proposalThinking}><ThinkingState label={activity.label ?? "Thinking"} /></div>
                                {!hasProposal ? <div className={styles.proposalSkeleton}><CardSkeleton lines={4} delayMs={120} /></div> : null}
                              </>
                            ) : null}
                          </div>
                        </article>
                      ) : isLast && !running && !error ? (
                        // A turn saved without its reply: the page was left (or reloaded) while the run was going.
                        <p className={styles.demoError} role="note">This request was interrupted before SupWallet answered. Nothing was submitted; ask again to get a fresh proposal.</p>
                      ) : null}
                    </div>
                  );
                })
              )}
              {error ? <p className={styles.demoError} role="alert">{errorText(error)} Start a new conversation and try again.</p> : null}
              <div ref={threadEnd} aria-hidden="true" />
            </div>
          </div>

          <footer className={styles.composerArea}>
            <div className={styles.runtimeBar}>
              <label><span>Provider</span><select value="demo" disabled aria-describedby="supwallet-provider-note"><option value="demo">Scripted (no key)</option></select></label>
              <label><span>Model</span><select value={model} disabled={running} onChange={(event) => pickModel(event.target.value)}>{EXPERIENCE_MODELS.map((option) => <option key={option} value={option}>{option}</option>)}</select></label>
              <div className={styles.runDock}><FrameworkXray inspection={inspection} /></div>
            </div>
            <span id="supwallet-provider-note" hidden>The scripted transport stands in for the network; the adapter, runtime, tools and cards are the real ones.</span>
            <form className={styles.composer} {...composer.rootProps}>
              <input {...composer.inputProps} placeholder="Ask SupWallet" aria-label="Ask SupWallet" />
              {composer.running ? (
                <button type="button" onClick={composer.stop} disabled={composer.stopping} aria-label="Stop"><StopIcon /></button>
              ) : (
                <button type="submit" disabled={!composer.canSend} aria-label="Send message"><PlayIcon /></button>
              )}
            </form>
          </footer>
        </section>
      </section>
    </div>
  );
}
