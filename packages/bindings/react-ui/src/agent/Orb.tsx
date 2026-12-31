"use client";

// Orb — the small animated glyph that stands in for "the agent is doing
// something". Five families, five variants each:
//
//   S1–S5  lattice — a 3×3 dot grid running waves, sweeps and comets
//   B1–B5  lens    — a few blurred discs focusing, revolving, blooming
//   C1–C5  ring    — 8 dots on a circle, chasing or pulsing
//   G1–G5  helix   — a projected wireframe globe, spun or turned ring by ring
//   M1–M5  morph   — 8 dots migrating between shapes
//
// The geometry is computed here and handed to CSS as custom properties; the
// keyframes in styles.css only interpolate between them. That split is what
// keeps 25 distinct motions on one small stylesheet: the shapes are data, not
// more CSS.
//
// Everything draws in `currentColor`, so the orb inherits the surrounding text
// colour and needs no theme handling of its own.

import type { CSSProperties } from "react";
import {
  ORB_SIZE as SIZE,
  ORB_STAGE as STAGE,
  ORB_TASKS,
  globeDots,
  isHelix,
  isLattice,
  isMorph,
  isRing,
  latticeCells,
  morphDots,
  ringDots,
  type OrbVariant,
} from "@supersolutions/super-chat-ui-core";

export {
  LATTICE_VARIANTS,
  LENS_VARIANTS,
  RING_VARIANTS,
  HELIX_VARIANTS,
  MORPH_VARIANTS,
  ORB_VARIANTS,
  ORB_TASKS,
  type OrbVariant,
  type LatticeVariant,
  type LensVariant,
  type RingVariant,
  type HelixVariant,
  type MorphVariant,
} from "@supersolutions/super-chat-ui-core";

/* ── component ────────────────────────────────────────────────────────────── */

export interface OrbProps {
  variant?: OrbVariant;
  /** Rendered edge length in px. The 28px geometry scales to fit. */
  size?: number;
  /** Accessible label, and the status text when `pill` is set. */
  label?: string;
  /** Wraps the orb and its label in a status pill. */
  pill?: boolean;
  className?: string;
  style?: CSSProperties;
}

export function Orb({ variant = "S1", size = SIZE, label, pill, className, style }: OrbProps) {
  const text = label ?? ORB_TASKS[variant] + "…";
  return (
    <span
      className={"sc-orb" + (className ? " " + className : "")}
      data-pill={pill ? "" : undefined}
      style={style}
    >
      <span
        className="sc-orb__glyph"
        // With a label beside it the glyph is decoration; alone it is the status.
        role={pill ? undefined : "img"}
        aria-label={pill ? undefined : text}
        aria-hidden={pill ? true : undefined}
        style={{ width: size, height: size, "--sc-orb-k": size / STAGE } as CSSProperties}
      >
        {isLattice(variant) ? (
          <span className="sc-orb__lattice" data-variant={variant}>
            {latticeCells(variant).map((c) => (
              <span
                key={c.key}
                className="sc-orb__cell"
                data-still={c.still ? "" : undefined}
                data-mid={c.mid ? "" : undefined}
                style={
                  {
                    left: c.left,
                    top: c.top,
                    animationDelay: c.delay + "ms",
                    "--sc-orb-ax": c.ax + "px",
                    "--sc-orb-ay": c.ay + "px",
                    "--sc-orb-bx": c.bx + "px",
                    "--sc-orb-by": c.by + "px",
                  } as CSSProperties
                }
              />
            ))}
          </span>
        ) : isRing(variant) ? (
          <span className="sc-orb__ring" data-variant={variant}>
            {ringDots(variant).map((d) => (
              <span
                key={d.key}
                className="sc-orb__ringdot"
                style={
                  {
                    "--sc-orb-rx": d.rx + "px",
                    "--sc-orb-ry": d.ry + "px",
                    animationDelay: d.delay + "ms",
                  } as CSSProperties
                }
              />
            ))}
          </span>
        ) : isHelix(variant) ? (
          <span className="sc-orb__helix" data-variant={variant}>
            {globeDots(variant).map((d) => (
              <span key={d.key} className="sc-orb__helixdot" style={d.style as CSSProperties} />
            ))}
          </span>
        ) : isMorph(variant) ? (
          <span className="sc-orb__morph" data-variant={variant}>
            {morphDots(variant).map((d) => (
              <span
                key={d.key}
                className="sc-orb__morphdot"
                style={
                  {
                    "--sc-m1": d.m1,
                    "--sc-m2": d.m2,
                    "--sc-m3": d.m3,
                    "--sc-m4": d.m4,
                    "--sc-m-depth": d.depth,
                    animationDelay: d.delay,
                  } as CSSProperties
                }
              />
            ))}
          </span>
        ) : (
          <span className="sc-orb__lens" data-variant={variant}>
            <span className="sc-orb__shape sc-orb__shape--a" />
            <span className="sc-orb__shape sc-orb__shape--b" />
            <span className="sc-orb__shape sc-orb__shape--c" />
            {variant === "B1" ? <span className="sc-orb__shape sc-orb__shape--d" /> : null}
          </span>
        )}
      </span>
      {pill ? <span className="sc-orb__label">{text}</span> : null}
    </span>
  );
}
