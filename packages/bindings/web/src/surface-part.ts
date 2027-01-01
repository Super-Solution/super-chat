// A surface component of the host's own (registered in its catalogue), drawn by the host's mount.

import type { SurfaceComponent } from "@supersolutions/super-harness-core";
import { h, render, unmount, view, type Child } from "./dom.js";

export type SurfacePartProps = {
  component: SurfaceComponent;
  /** Props with every binding resolved. */
  props: Record<string, unknown>;
  /** The component's children, already drawn: put this element where they belong, or leave it out. */
  children: HTMLElement;
  /** True while the spec is still streaming: nothing may be acted on yet. */
  partial: boolean;
};

export type SurfacePart = (element: HTMLElement, props: SurfacePartProps) => { update(props: SurfacePartProps): void; destroy(): void };

type Props = { part: SurfacePart; component: SurfaceComponent; props: Record<string, unknown>; partial: boolean; children: Child; failed: () => Child; key?: string };
type State = { handle?: ReturnType<SurfacePart>; children?: HTMLElement; seen?: string; failed: boolean };

export const surfacePart = view<Props, State>({
  state: () => ({ failed: false }),
  render: ({ failed }, state) => (state.failed ? h("div", { class: "sc-surface-custom" }, failed()) : h("div", { class: "sc-surface-custom", external: true })),
  effect: (el, { part, component, props, partial, children }, state, api) => {
    if (state.failed) return;
    if (!state.children) {
      state.children = document.createElement("div");
      state.children.className = "sc-surface-custom__children";
    }
    render(state.children, children);
    const next: SurfacePartProps = { component, props, partial, children: state.children };
    const signature = JSON.stringify([component, props, partial]);
    try {
      if (!state.handle) state.handle = part(el, next);
      else if (signature !== state.seen) state.handle.update(next);
      state.seen = signature;
    } catch (error) {
      console.error("[super-chat] Part of an interface failed to render.", error);
      state.failed = true;
      api.redraw();
    }
  },
  destroy: (state) => {
    if (state.children) unmount(state.children);
    try {
      state.handle?.destroy();
    } catch (error) {
      console.error("[super-chat]", error);
    }
  },
});
