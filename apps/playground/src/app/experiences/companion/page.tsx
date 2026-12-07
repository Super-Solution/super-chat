"use client";

import { useEffect, useRef, useState } from "react";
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
import { CHECK_INS, MILO_MOMENT_KIND, createMiloAgent } from "@/agent/experiences/companion";
import { MiloAvatar, MiloMomentCardView } from "./MiloMomentCard";
import styles from "./companion.module.css";

const RENDERERS: CardRendererMap = { ...BUILTIN_RENDERERS, [MILO_MOMENT_KIND]: MiloMomentCardView as CardRendererMap[string] };

function SendIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6.5 10.5 12 5l5.5 5.5" /></svg>;
}

function StopIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.5" /></svg>;
}

export default function CompanionExperience() {
  const agent = useExperienceAgent(() => createMiloAgent());
  return (
    <AgentProvider client={agent.client}>
      <CardRendererProvider renderers={RENDERERS} registry={agent.cards}>
        <Milo agent={agent} />
      </CardRendererProvider>
    </AgentProvider>
  );
}

function Milo({ agent }: { agent: ExperienceAgent }) {
  const client = useAgentClient();
  const { turns, status, running, activity, error } = useConversation();
  const inspection = useRunInspection(agent);
  const composer = useComposer();
  const [model, setModel] = useState(client.getConfig().model);
  const threadEnd = useRef<HTMLDivElement>(null);

  const blockCount = turns.reduce((n, t) => n + 1 + (t.reply?.blocks.length ?? 0), 0);
  useEffect(() => {
    if (!turns.length) return;
    threadEnd.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "end" });
  }, [blockCount, turns.length]);

  const begin = (prompt: string) => {
    if (!client.isRunning) void client.send(prompt);
  };
  const pickModel = (next: string) => {
    client.configure({ model: next });
    setModel(next);
  };

  return (
    <div className={styles.page} data-experience="companion">
      <ExperienceBar current="companion" />
      <section className={styles.app} aria-label="Milo companion chat">
        <aside className={styles.sidebar}>
          <div className={styles.sidebarBrand}><MiloAvatar /><div><strong>Milo</strong><span>your quiet companion</span></div></div>
          <button className={styles.newChat} type="button" onClick={() => client.newThread()} disabled={running}>New conversation</button>
          <nav aria-label="Recent conversations">
            <strong>Recent</strong>
            <button type="button" className={styles.activeThread}>Today’s check-in</button>
            <button type="button">A hard afternoon</button>
            <button type="button">Small wins</button>
          </nav>
          <p>Milo remembers within this tab only.</p>
        </aside>

        <section className={styles.chatShell}>
          <header className={styles.chatHeader}>
            <div><MiloAvatar small /><span><strong>Milo</strong><small>{running ? "Responding…" : "Here with you"}</small></span></div>
            {turns.length ? <button type="button" onClick={() => void client.regenerate()} disabled={running}>Replay</button> : null}
          </header>

          <div className={styles.thread} aria-live="polite">
            <div className={styles.threadInner}>
              <article className={styles.assistantTurn}>
                <MiloAvatar small />
                <div className={styles.messageBody}>
                  <strong>Milo</strong>
                  <p>Hey, I’m Milo. You can tell me what this moment feels like, or choose a place to begin.</p>
                </div>
              </article>

              {!turns.length ? (
                <div className={styles.prompts} aria-label="Conversation starters">
                  {CHECK_INS.map((item) => <button key={item.id} type="button" onClick={() => begin(item.prompt)}>{item.label}<span>{item.prompt}</span></button>)}
                </div>
              ) : (
                turns.map((turn, index) => {
                  const reply = turn.reply;
                  const isLast = index === turns.length - 1;
                  const blocks = reply?.blocks ?? [];
                  const waiting = isLast && running;
                  // Until the first words arrive, say what the run is doing; once a card is being made, hold its place.
                  const cardComing = waiting && activity.tool === "visualize";
                  return (
                    <div key={turn.id}>
                      <article className={styles.userTurn}><p>{turn.text}</p></article>
                      {reply || waiting ? (
                        <article className={styles.assistantTurn}>
                          <MiloAvatar small />
                          <div className={styles.messageBody}>
                            <strong>Milo</strong>
                            {waiting && !blocks.length ? (
                              <>
                                <div className={styles.thinking}><ThinkingState label={activity.label ?? "Thinking"} /></div>
                                <div className={styles.cardLoading}><CardSkeleton lines={2} delayMs={140} /></div>
                              </>
                            ) : null}
                            {blocks.map((block, i) =>
                              block.type === "text" ? (
                                <p key={block.key}>{block.text}{reply?.live && i === blocks.length - 1 ? <StreamCaret /> : null}</p>
                              ) : (
                                <ExperienceCard key={block.key} card={block.card} />
                              ),
                            )}
                            {cardComing && blocks.length ? <div className={styles.cardLoading}><CardSkeleton lines={2} delayMs={100} /></div> : null}
                          </div>
                        </article>
                      ) : null}
                    </div>
                  );
                })
              )}
              {error ? <p className={styles.errorLine} role="alert">{errorText(error)}</p> : null}
              <div ref={threadEnd} />
            </div>
          </div>

          <footer className={styles.composerArea}>
            <div className={styles.runtimeBar}>
              <label><span>Provider</span><select value="demo" disabled><option value="demo">Scripted (no key)</option></select></label>
              <label><span>Model</span><select value={model} disabled={running} onChange={(event) => pickModel(event.target.value)}>{EXPERIENCE_MODELS.map((m) => <option key={m} value={m}>{m}</option>)}</select></label>
              <div className={styles.runDetails}><FrameworkXray inspection={inspection} /></div>
            </div>
            <form className={styles.composer} {...composer.rootProps}>
              <input {...composer.inputProps} placeholder="Message Milo" aria-label="Message Milo" />
              {composer.running ? (
                <button type="button" onClick={composer.stop} disabled={composer.stopping} aria-label="Stop"><StopIcon /></button>
              ) : (
                <button type="submit" disabled={!composer.canSend} aria-label="Send message"><SendIcon /></button>
              )}
            </form>
          </footer>
        </section>
      </section>
    </div>
  );
}
