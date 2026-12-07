"use client";

// The renderer for Milo's `milo-moment` card kind (agent/experiences/companion.ts):
// a breathing guide, a note of company, or a keepsake. The words are the
// card's; only the hearts after "Send a little warmth" are local.

import { useState } from "react";
import type { CardRendererProps } from "@supersolutions/super-chat-ui";
import type { MiloMomentSpec } from "../../../agent/experiences/companion";
import styles from "./companion.module.css";

const HEART_PATTERN = [12, 29, 48, 68, 86] as const;

export function MiloAvatar({ small = false }: { small?: boolean }) {
  return <span className={small ? styles.avatarSmall : styles.avatar} aria-hidden="true">M</span>;
}

export function HeartIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.2 4.6 13A5 5 0 0 1 11.5 5.8l.5.6.5-.6A5 5 0 0 1 19.4 13L12 20.2Z" /></svg>;
}

function Keepsake({ spec }: { spec: MiloMomentSpec }) {
  // Starts at 1: the hearts rise once when the keepsake arrives, and again at each press.
  const [burst, setBurst] = useState(1);
  return (
    <section className={styles.keepsake} aria-label="Generated keepsake">
      <div className={styles.keepsakeHead}><span>{spec.title}</span><HeartIcon /></div>
      <blockquote>{spec.body}</blockquote>
      {spec.note ? <p>{spec.note}</p> : null}
      <button type="button" onClick={() => setBurst((n) => n + 1)}><HeartIcon /> Send a little warmth</button>
      <div className={styles.heartField} aria-hidden="true" key={burst}>
        {HEART_PATTERN.map((left, index) => <i key={`${burst}-${index}`} style={{ left: `${left}%`, animationDelay: `${index * 80}ms` }} />)}
      </div>
    </section>
  );
}

export function MiloMomentCardView({ spec }: CardRendererProps<MiloMomentSpec>) {
  if (spec.variant === "breath") {
    return (
      <section className={styles.breathCard} aria-label={`${spec.title}. ${spec.body}${spec.note ? ` ${spec.note}.` : ""}`}>
        <div className={styles.breathCopy}>
          <strong>{spec.title}</strong>
          <p>{spec.body}</p>
          {spec.note ? <span>{spec.note}</span> : null}
        </div>
        <div className={styles.breathVisual} aria-hidden="true">
          <i className={styles.breathHalo} />
          <i className={styles.breathCore} />
          <div className={styles.breathPhases}>
            <span className={styles.breatheIn}>Breathe in</span>
            <span className={styles.breatheOut}>Breathe out</span>
            <span className={styles.breatheStatic}>Slow breath</span>
          </div>
        </div>
      </section>
    );
  }
  if (spec.variant === "presence") {
    return (
      <section className={styles.presenceCard} aria-label={spec.title}>
        <div className={styles.presenceMark} aria-hidden="true"><MiloAvatar small /></div>
        <div>
          <strong>{spec.title}</strong>
          <p>{spec.body}</p>
        </div>
      </section>
    );
  }
  return <Keepsake spec={spec} />;
}
