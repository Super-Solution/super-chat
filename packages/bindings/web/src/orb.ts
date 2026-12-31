// Orb: the small animated glyph that stands for "the agent is doing something". The geometry is ui-core's; styles.css
// only interpolates it.

import { ORB_SIZE, ORB_STAGE, ORB_TASKS, globeDots, isHelix, isLattice, isMorph, isRing, latticeCells, morphDots, ringDots, type OrbVariant } from "@supersolutions/super-chat-ui-core";
import { h, type VNode } from "./dom.js";

export type OrbOptions = {
  variant?: OrbVariant;
  /** Rendered edge length in px. */
  size?: number;
  /** Accessible label, and the words beside it when `pill` is set. */
  label?: string;
  /** Wrap the orb and its label in a status pill. */
  pill?: boolean;
  key?: string;
};

function glyph(variant: OrbVariant): VNode {
  if (isLattice(variant)) {
    return h(
      "span",
      { class: "sc-orb__lattice", "data-variant": variant },
      latticeCells(variant).map((c) =>
        h("span", {
          key: c.key,
          class: "sc-orb__cell",
          "data-still": c.still ? "" : undefined,
          "data-mid": c.mid ? "" : undefined,
          style: { left: `${c.left}px`, top: `${c.top}px`, animationDelay: `${c.delay}ms`, "--sc-orb-ax": `${c.ax}px`, "--sc-orb-ay": `${c.ay}px`, "--sc-orb-bx": `${c.bx}px`, "--sc-orb-by": `${c.by}px` },
        }),
      ),
    );
  }
  if (isRing(variant)) {
    return h(
      "span",
      { class: "sc-orb__ring", "data-variant": variant },
      ringDots(variant).map((d) => h("span", { key: d.key, class: "sc-orb__ringdot", style: { "--sc-orb-rx": `${d.rx}px`, "--sc-orb-ry": `${d.ry}px`, animationDelay: `${d.delay}ms` } })),
    );
  }
  if (isHelix(variant)) {
    return h(
      "span",
      { class: "sc-orb__helix", "data-variant": variant },
      globeDots(variant).map((d) => h("span", { key: d.key, class: "sc-orb__helixdot", style: d.style })),
    );
  }
  if (isMorph(variant)) {
    return h(
      "span",
      { class: "sc-orb__morph", "data-variant": variant },
      morphDots(variant).map((d) =>
        h("span", { key: d.key, class: "sc-orb__morphdot", style: { "--sc-m1": d.m1, "--sc-m2": d.m2, "--sc-m3": d.m3, "--sc-m4": d.m4, "--sc-m-depth": d.depth, animationDelay: d.delay } }),
      ),
    );
  }
  return h(
    "span",
    { class: "sc-orb__lens", "data-variant": variant },
    (variant === "B1" ? ["a", "b", "c", "d"] : ["a", "b", "c"]).map((s) => h("span", { class: `sc-orb__shape sc-orb__shape--${s}` })),
  );
}

export function orb({ variant = "S1", size = ORB_SIZE, label, pill, key }: OrbOptions = {}): VNode {
  const text = label ?? `${ORB_TASKS[variant]}…`;
  return h(
    "span",
    { key, class: "sc-orb", "data-pill": pill ? "" : undefined },
    h(
      "span",
      {
        class: "sc-orb__glyph",
        role: pill ? undefined : "img",
        "aria-label": pill ? undefined : text,
        "aria-hidden": pill ? "true" : undefined,
        style: { width: `${size}px`, height: `${size}px`, "--sc-orb-k": size / ORB_STAGE },
      },
      glyph(variant),
    ),
    pill ? h("span", { class: "sc-orb__label" }, text) : null,
  );
}
