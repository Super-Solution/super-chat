import { h, type VNode } from "./dom.js";

const stroke = { fill: "none", stroke: "currentColor", "stroke-width": 1.5, "stroke-linecap": "round", "stroke-linejoin": "round" };
const path = (d: string, extra: Record<string, unknown> = stroke) => h("path", { d, ...extra });
const svg = (size: number, box: number, children: VNode[], props: Record<string, unknown> = { "aria-hidden": true }) =>
  h("svg", { class: "sc-mark", width: size, height: size, viewBox: `0 0 ${box} ${box}`, ...props }, ...children);

export type StatusMarkKind = "done" | "active" | "pending" | "failed" | "skipped";

export function statusMark(kind: StatusMarkKind, label?: string): VNode {
  const shape =
    kind === "done" ? [path("M2.5 6.3 4.9 8.6 9.5 3.6")]
    : kind === "failed" ? [path("M3.2 3.2l5.6 5.6M8.8 3.2l-5.6 5.6")]
    : kind === "skipped" ? [path("M3 6h6")]
    : kind === "pending" ? [h("circle", { cx: 6, cy: 6, r: 4, ...stroke })]
    : [h("circle", { cx: 6, cy: 6, r: 4, ...stroke, opacity: 0.35 }), path("M6 2a4 4 0 0 1 4 4")];
  return svg(12, 12, shape, label ? { role: "img", "aria-label": label } : { "aria-hidden": true });
}

export const chevron = (up = false): VNode => svg(10, 12, [path(up ? "M2.5 7.5 6 4l3.5 3.5" : "M2.5 4.5 6 8l3.5-3.5")]);

export function toneIcon(kind: "info" | "warning" | "danger" | "success"): VNode {
  const shape =
    kind === "info" ? [h("circle", { cx: 8, cy: 8, r: 5.5, ...stroke }), path("M8 7.5v3.2M8 5.4v.05")]
    : kind === "warning" ? [path("M8 2.5 14 13H2L8 2.5ZM8 6.5v3M8 11.4v.05")]
    : kind === "danger" ? [h("circle", { cx: 8, cy: 8, r: 5.5, ...stroke }), path("M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4")]
    : [path("M3.5 8.4 6.6 11.3 12.5 4.9")];
  return svg(16, 16, shape);
}

export const attachIcon = (): VNode =>
  svg(15, 24, [path("M20 11.5 12.2 19.3a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8", { ...stroke, "stroke-width": 1.8 })]);
export const fileIcon = (): VNode => svg(13, 24, [path("M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Zm0 0v5h5", { ...stroke, "stroke-width": 1.8 })]);
export const imageIcon = (): VNode => svg(13, 24, [h("rect", { x: 3.5, y: 4.5, width: 17, height: 15, rx: 2.5, ...stroke }), path("m4 16 4.5-4.5 4 4L16 12l4 4")]);
export const toolIcon = (): VNode => svg(12, 16, [path("M10.5 2.5a3.5 3.5 0 0 0-3.3 4.6L2.6 11.7a1.2 1.2 0 0 0 1.7 1.7l4.6-4.6a3.5 3.5 0 0 0 4.6-4.3L11.4 6.6 9.4 4.6l2.1-2.1a3.5 3.5 0 0 0-1 0Z")]);
export const speakerIcon = (): VNode => svg(13, 24, [path("M11 5 6.5 9H3.5v6h3l4.5 4V5ZM15 9a4 4 0 0 1 0 6M17.5 6.5a7.5 7.5 0 0 1 0 11", { ...stroke, "stroke-width": 1.8 })]);
export const thumbIcon = (down: boolean): VNode =>
  svg(13, 24, [path("M7 11v9H4v-9h3Zm0 0 4-7a2 2 0 0 1 2 2v4h5.5a1.8 1.8 0 0 1 1.8 2.2l-1.4 6.3a2 2 0 0 1-2 1.5H7", { ...stroke, "stroke-width": 1.8 })], { "aria-hidden": true, ...(down ? { style: "transform:rotate(180deg)" } : {}) });
export const pencilIcon = (): VNode =>
  svg(14, 16, [path("M10.6 2.6a1.5 1.5 0 0 1 2.1 0l.7.7a1.5 1.5 0 0 1 0 2.1L6 12.8 2.5 13.5l.7-3.5 7.4-7.4Z", { ...stroke, "stroke-width": 1.4 })]);

export const classed = (node: VNode, name: string): VNode => ({ ...node, props: { ...node.props, class: name } });

/** A dashed circle: here now, not kept. */
export const temporaryIcon = (): VNode =>
  h(
    "svg",
    { viewBox: "0 0 16 16", width: 12, height: 12, "aria-hidden": true, fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-dasharray": "2.4 2.2" },
    h("circle", { cx: "8", cy: "8", r: "5.75" }),
  );
