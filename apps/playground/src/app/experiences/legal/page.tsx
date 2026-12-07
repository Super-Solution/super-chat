"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AgentProvider, useAgentClient, useAgentState } from "@supersolutions/super-chat-react";
import {
  BUILTIN_RENDERERS,
  CardRendererProvider,
  CardSkeleton,
  Composer,
  DocumentQuoteProvider,
  ThinkingState,
  useDocumentQuotes,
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
import { toolOutputs } from "@/agent/experiences/inspect";
import {
  CONTRACT,
  CONTRACT_BLOCKS,
  LEGAL_PROMPT,
  createCounselAgent,
  type ContractFinding,
  type RiskId,
} from "@/agent/experiences/legal";
import styles from "./legal.module.css";

function Icon({ name }: { name: "play" | "copy" | "bookmark" | "page" | "minus" | "plus" | "quote" | "send" }) {
  const paths = {
    play: <path d="m8 5 9 7-9 7Z" />,
    copy: <><rect x="8" y="8" width="10" height="11" rx="1" /><path d="M15 8V5H5v11h3" /></>,
    bookmark: <path d="M7 4h10v16l-5-3-5 3Z" />,
    page: <><path d="M7 3h8l4 4v14H7Z" /><path d="M15 3v5h4M10 12h6M10 16h6" /></>,
    minus: <path d="M6 12h12" />,
    plus: <path d="M6 12h12M12 6v12" />,
    quote: <path d="M6 17c2.5-1 3.5-3 3.5-6H6V6h5v5c0 4-1.8 6.6-5 8Zm8 0c2.5-1 3.5-3 3.5-6H14V6h5v5c0 4-1.8 6.6-5 8Z" />,
    send: <path d="M5 12h13M13 6l6 6-6 6" />,
  };
  return <svg viewBox="0 0 24 24" aria-hidden="true">{paths[name]}</svg>;
}

function blockIndex(id: string): number {
  return CONTRACT_BLOCKS.findIndex((b) => b.id === id);
}

function Clause({ finding, active, staged, enabled, onSelect }: {
  finding: ContractFinding;
  active: boolean;
  staged: boolean;
  enabled: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={`${styles.clause} ${active ? styles.clauseActive : ""} ${staged ? styles.clauseStaged : ""}`}
      aria-pressed={active}
      aria-label={`${staged ? `${finding.current} ${finding.fallback}` : finding.current}. ${finding.section}, ${finding.title}. ${staged ? "Fallback language staged." : "Open finding."}`}
      disabled={!enabled}
      onClick={onSelect}
    >
      {staged ? <><del>{finding.current}</del><ins>{finding.fallback}</ins></> : finding.current}
    </button>
  );
}

export default function LegalExperience() {
  const agent = useExperienceAgent(() => createCounselAgent());
  return (
    <AgentProvider client={agent.client}>
      <CardRendererProvider renderers={BUILTIN_RENDERERS} registry={agent.cards}>
        <DocumentQuoteProvider>
          <Counsel agent={agent} />
        </DocumentQuoteProvider>
      </CardRendererProvider>
    </AgentProvider>
  );
}

function Counsel({ agent }: { agent: ExperienceAgent }) {
  const client = useAgentClient();
  const quoteBus = useDocumentQuotes();
  const { turns, running, activity, error } = useConversation();
  const inspection = useRunInspection(agent);
  const messages = useAgentState((s) => s.messages);
  const run = useAgentState((s) => s.run);
  const [model, setModel] = useState(client.getConfig().model);
  const [activeRiskId, setActiveRiskId] = useState<RiskId>("liability");
  const [stagedRisks, setStagedRisks] = useState<RiskId[]>([]);
  const [copied, setCopied] = useState(false);
  const [selection, setSelection] = useState<{ text: string; from: number; to: number } | null>(null);
  const paperRef = useRef<HTMLElement | null>(null);

  // The findings are what `flagClauses` returned, in this conversation. Nothing to show until it has run.
  const findings = useMemo(() => {
    const outputs = toolOutputs<{ findings?: ContractFinding[] }>("flagClauses", messages, run);
    return outputs.at(-1)?.findings ?? [];
  }, [messages, run]);
  const findingOf = (id: RiskId) => findings.find((f) => f.id === id);
  const findingsVisible = findings.length > 0;
  const activeRisk = findingOf(activeRiskId) ?? findings[0];
  const activeIsStaged = activeRisk ? stagedRisks.includes(activeRisk.id) : false;
  const reading = running && activity.tool === "readContract";
  const tracing = running && activity.tool === "flagClauses";

  // A selection inside the paper can be quoted into the question.
  useEffect(() => {
    const onChange = () => {
      const sel = window.getSelection();
      const paper = paperRef.current;
      if (!sel || sel.isCollapsed || !paper || !sel.anchorNode || !sel.focusNode || !paper.contains(sel.anchorNode) || !paper.contains(sel.focusNode)) {
        setSelection(null);
        return;
      }
      const blockOf = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>("[data-block]")?.dataset.block;
      const a = blockIndex(blockOf(sel.anchorNode) ?? "");
      const b = blockIndex(blockOf(sel.focusNode) ?? "");
      const text = sel.toString().replace(/\s+/g, " ").trim();
      if (a < 0 || b < 0 || !text) return setSelection(null);
      setSelection({ text, from: Math.min(a, b), to: Math.max(a, b) });
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []);

  function quote(text: string, from: number, to: number) {
    const source = CONTRACT_BLOCKS[from]?.text ?? "";
    const start = Math.max(0, source.indexOf(text));
    quoteBus?.add({ docId: CONTRACT.docId, title: CONTRACT.title, revision: CONTRACT.revision, blocks: [from, to], start, end: start + text.length, text });
  }

  function runReview() {
    if (client.isRunning) return;
    setStagedRisks([]);
    setCopied(false);
    void client.send(LEGAL_PROMPT);
  }

  function selectRisk(id: RiskId) {
    setActiveRiskId(id);
    setCopied(false);
  }

  function toggleRedline() {
    if (!activeRisk) return;
    setStagedRisks((current) => current.includes(activeRisk.id) ? current.filter((id) => id !== activeRisk.id) : [...current, activeRisk.id]);
  }

  async function copyBrief() {
    if (!activeRisk) return;
    const brief = `${activeRisk.title}\n${activeRisk.rationale}\nFallback: ${activeRisk.fallback}\nSource: ${activeRisk.citation}`;
    try {
      await navigator.clipboard.writeText(brief);
    } catch {
      // The visible confirmation keeps the demo usable when clipboard permission is unavailable.
    }
    setCopied(true);
  }

  const pickModel = (next: string) => {
    client.configure({ model: next });
    setModel(next);
  };

  const clause = (id: RiskId) => {
    const finding = findingOf(id);
    const block = CONTRACT_BLOCKS.find((b) => b.finding === id)!;
    return finding
      ? <Clause finding={finding} active={activeRisk?.id === id} staged={stagedRisks.includes(id)} enabled onSelect={() => selectRisk(id)} />
      : <span>{block.text}</span>;
  };
  const para = (id: string) => {
    const block = CONTRACT_BLOCKS.find((b) => b.id === id)!;
    return <p data-block={block.id}><b>{block.label}</b> {block.finding ? clause(block.finding) : block.text}</p>;
  };

  const status = running ? (activity.label ?? "Counsel is answering") : error ? "Run failed" : findingsVisible ? "Review ready" : "No review has been run";
  const lastTurn = turns.at(-1);

  return (
    <div className={styles.page}>
      <ExperienceBar current="legal" />

      <header className={styles.matterToolbar}>
        <div className={styles.matterField}>
          <span>Matter</span>
          <strong>Northstar Labs v. Vertex Systems</strong>
        </div>
        <div className={`${styles.matterField} ${styles.documentField}`}>
          <span>Document</span>
          <strong>{CONTRACT.title} · {CONTRACT.effective}</strong>
        </div>
        <div className={styles.selectField}>
          <span>Provider</span>
          <strong title="The scripted transport stands in for the network; the adapter, runtime, tools and cards are the real ones.">Scripted (no key)</strong>
        </div>
        <label className={styles.selectField}>
          <span>Model</span>
          <select value={model} disabled={running} onChange={(event) => pickModel(event.target.value)}>
            {EXPERIENCE_MODELS.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
        <div className={styles.reviewFocus}>
          <span>Review focus</span>
          <strong>Risk &amp; negotiation</strong>
        </div>
        <button type="button" className={styles.runButton} onClick={runReview} disabled={running}>
          <Icon name="play" />
          {running ? "Reviewing…" : findingsVisible ? "Run again" : "Run review"}
        </button>
      </header>

      <div className={styles.workspace}>
        <aside className={styles.findingsPane} aria-label="Contract findings">
          <header className={styles.paneHeader}>
            <h1>Findings</h1>
            <span>{findings.length}</span>
          </header>

          {findingsVisible ? (
            <ol className={styles.findingList}>
              {findings.map((risk, index) => (
                <li key={risk.id}>
                  <button
                    type="button"
                    className={risk.id === activeRisk?.id ? styles.findingActive : ""}
                    aria-pressed={risk.id === activeRisk?.id}
                    onClick={() => selectRisk(risk.id)}
                  >
                    <span className={styles.findingNumber}>{index + 1}</span>
                    <span className={styles.findingContent}>
                      <span className={styles.findingTitle}>
                        <strong>{risk.title}</strong>
                        <em className={risk.severity === "High" ? styles.high : styles.medium}>{risk.severity}</em>
                      </span>
                      <span>{risk.signal}</span>
                      <small>{risk.section} · Page {risk.page}{stagedRisks.includes(risk.id) ? " · Added to redline" : ""}</small>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <div className={styles.emptyFindings}>
              <span className={styles.emptyDocument}><Icon name="page" /></span>
              <strong>{running ? status : "No review has been run"}</strong>
              <p>Run the review to have the agent read the agreement and flag negotiation risks.</p>
            </div>
          )}
          {findingsVisible ? <footer className={styles.findingsFooter}>{findings.length} findings</footer> : null}
        </aside>

        <section className={styles.documentPane} aria-label="Source document">
          <div className={styles.documentToolbar}>
            <div className={styles.pageControls}>
              <Icon name="page" />
              <span>Page 7</span>
              <span>of 12</span>
            </div>
            <button
              type="button"
              className={styles.quoteButton}
              disabled={!selection}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (!selection) return;
                quote(selection.text, selection.from, selection.to);
                window.getSelection()?.removeAllRanges();
              }}
            >
              <Icon name="quote" /> Quote selection
            </button>
            <div className={styles.zoomControls}>
              <button type="button" disabled aria-label="Zoom out"><Icon name="minus" /></button>
              <span>100%</span>
              <button type="button" disabled aria-label="Zoom in"><Icon name="plus" /></button>
            </div>
          </div>

          <div className={styles.documentCanvas} tabIndex={0} role="region" aria-label="Contract">
            <article ref={paperRef} className={styles.paper} aria-label="Synthetic Vertex Master Services Agreement">
              <header className={styles.paperHeader}>
                <span>Vertex Systems, Inc.</span>
                <h2>Master Services Agreement</h2>
                <p>Effective September 1, 2026</p>
              </header>

              <p className={styles.recital} data-block="recital">{CONTRACT_BLOCKS[0]!.text}</p>

              <section className={styles.contractSection}>
                <h3><span>8.</span> Indemnification</h3>
                {para("8.1")}
                {para("8.2")}
              </section>

              <section className={styles.contractSection}>
                <h3><span>10.</span> Limitation of Liability</h3>
                {para("10.1")}
                {para("10.2")}
              </section>

              <section className={styles.contractSection}>
                <h3><span>13.</span> Term and Renewal</h3>
                {para("13.3")}
              </section>

              <footer className={styles.paperFooter}><span>Vertex Systems, Inc. · Confidential</span><span>7</span></footer>
            </article>

            {reading ? (
              <div className={styles.processingOverlay} aria-hidden="true">
                <span className={styles.processingDocument}><Icon name="page" /></span>
                <strong>{activity.label ?? "Reading"}</strong>
                <div><i /></div>
              </div>
            ) : null}
            {tracing ? <div className={styles.scanLine} aria-hidden="true" /> : null}
          </div>
        </section>

        <aside className={styles.briefPane} aria-label="Selected finding brief">
          {activeRisk ? (
            <header className={styles.briefHeader}>
              <span>Finding {findings.findIndex((risk) => risk.id === activeRisk.id) + 1} of {findings.length}</span>
              <button type="button" className={styles.bookmarkButton} aria-label="Bookmark finding"><Icon name="bookmark" /></button>
            </header>
          ) : null}
          <div className={styles.briefBody}>
            {activeRisk ? (
              <>
                <div className={styles.briefTitle}>
                  <h2>{activeRisk.title}</h2>
                  <em className={activeRisk.severity === "High" ? styles.high : styles.medium}>{activeRisk.severity}</em>
                </div>
                <p className={styles.citation}>{activeRisk.section} · Page {activeRisk.page}</p>

                <section className={styles.analysis}>
                  <h3>Issue</h3>
                  <p>{activeRisk.signal}</p>
                  <h3>Why it matters</h3>
                  <p>{activeRisk.rationale}</p>
                </section>

                <section className={styles.paperComparison}>
                  <h3>Current paper</h3>
                  <p className={styles.currentPaper}>{activeRisk.current}</p>
                  <h3>Counsel fallback</h3>
                  <p className={styles.fallbackPaper}>{activeRisk.fallback}</p>
                </section>

                <button
                  type="button"
                  className={styles.sourceLink}
                  onClick={() => document.querySelector<HTMLElement>(`[aria-label*="${activeRisk.section}, "]`)?.focus()}
                >
                  {activeRisk.citation}
                </button>
              </>
            ) : running ? (
              <div className={styles.briefLoading}>
                <ThinkingState label={status} />
                <CardSkeleton lines={4} delayMs={160} />
              </div>
            ) : (
              <div className={styles.emptyBrief}>
                <span className={styles.emptyRule} />
                <h2>Selected brief</h2>
                <p>Run the review, then select a finding to inspect counsel analysis and stage a redline. Quote any passage to ask about it.</p>
              </div>
            )}

            {lastTurn?.reply ? (
              <section className={styles.counselNote} aria-label="Counsel's answer" aria-live="polite">
                <h3>Counsel</h3>
                <p className={styles.counselAsked}>{lastTurn.quotes.length ? `“${lastTurn.quotes[0]!.text}” — ` : ""}{lastTurn.text}</p>
                {lastTurn.reply.blocks.map((block, i) =>
                  block.type === "text" ? (
                    <p key={block.key} className={styles.counselText}>{block.text}{lastTurn.reply!.live && i === lastTurn.reply!.blocks.length - 1 ? <StreamCaret /> : null}</p>
                  ) : (
                    <div key={block.key} className={styles.counselCard}><ExperienceCard card={block.card} /></div>
                  ),
                )}
              </section>
            ) : null}
            {error ? <p className={styles.counselError} role="alert">{errorText(error)}</p> : null}
          </div>

          {activeRisk ? (
            <footer className={styles.briefActions}>
              <button type="button" className={styles.redlineButton} onClick={toggleRedline}>
                {activeIsStaged ? "Remove from redline" : "Add to redline"}
              </button>
              <button
                type="button"
                className={styles.copyButton}
                onClick={() => {
                  const i = CONTRACT_BLOCKS.findIndex((b) => b.finding === activeRisk.id);
                  quote(activeRisk.current, i, i);
                }}
                aria-label="Quote this clause in a question"
              >
                <Icon name="quote" />
                <span>Quote</span>
              </button>
              <button type="button" className={styles.copyButton} onClick={() => void copyBrief()} aria-label="Copy brief">
                <Icon name="copy" />
                <span>{copied ? "Copied" : "Copy"}</span>
              </button>
            </footer>
          ) : null}

          <Composer.Root className={styles.counselComposer}>
            <Composer.Quotes />
            <Composer.Input placeholder="Ask about the agreement or a quoted passage" />
            <Composer.Send><Icon name="send" /><span className={styles.srOnly}>Ask counsel</span></Composer.Send>
            <Composer.Stop>Stop</Composer.Stop>
          </Composer.Root>
        </aside>
      </div>

      <footer className={styles.statusBar}>
        <div className={styles.runStatus} role="status" aria-live="polite">
          <span>{status}</span>
          {stagedRisks.length > 0 ? <b>{stagedRisks.length} redline{stagedRisks.length > 1 ? "s" : ""} staged</b> : null}
        </div>
        <div className={styles.runDock}><FrameworkXray inspection={inspection} /></div>
      </footer>
    </div>
  );
}
