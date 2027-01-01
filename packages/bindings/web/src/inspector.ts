// The context inspector: what was actually sent to the model, and what was left out.

import type { AgentClient } from "@supersolutions/super-chat-client";
import type { TraceEntry } from "@supersolutions/super-harness-core";
import { h, type Child, type VNode } from "./dom.js";
import { mount, type MountHandle } from "./host.js";

export type MountContextInspectorOptions = { client: AgentClient };

const TONE: Record<TraceEntry["status"], string> = { included: "positive", truncated: "warning", compacted: "info", dropped: "warning", failed: "negative" };

const tok = (value: number): VNode => h("span", { class: "sc-mono" }, `${value.toLocaleString()} tok`);

const bar = (label: string, value: number, total: number): VNode =>
  h(
    "div",
    { class: "sc-bar" },
    h("div", { class: "sc-bar__head" }, h("span", null, label), tok(value)),
    h("div", { class: "sc-bar__track" }, h("div", { class: "sc-bar__fill", style: { width: `${total > 0 ? Math.min(100, (value / total) * 100) : 0}%` } })),
  );

const section = (...children: Child[]) => h("div", { class: "sc-panel__section" }, ...children);
const heading = (...children: Child[]) => h("div", { class: "sc-panel__label" }, ...children);

function view(client: AgentClient): VNode {
  const run = client.store.get().run;
  const trace = run.trace;
  const config = client.getConfig();
  const skills = config.contextBuilder.skillRegistry?.list() ?? [];
  const title = h("div", { class: "sc-panel__title" }, "Context");

  if (!trace) {
    return h(
      "div",
      { class: "sc-panel" },
      title,
      h("p", { class: "sc-muted" }, "Send a message to see exactly what gets assembled and sent."),
      section(
        heading("Registered skills"),
        h(
          "ul",
          { class: "sc-list" },
          skills.map((s) => h("li", { key: s.id }, h("code", { class: "sc-mono" }, s.id), " ", h("span", { class: "sc-pill" }, s.mode))),
          skills.length === 0 ? h("li", { class: "sc-muted" }, "None registered.") : null,
        ),
      ),
    );
  }

  const detail = trace.entries.find((e) => e.id === "skills")?.detail ?? "";
  const matched = detail === "none matched" ? [] : detail.split(",").map((s) => s.trim().replace(/\(.*\)$/, "")).filter(Boolean);
  const recorded = run.toolNames;
  const resolution = config.toolResolution;
  const active = config.tools && resolution ? config.tools.resolve(recorded?.length ? { ...resolution, allow: recorded } : resolution).map((t) => t.name) : [];
  const presets = resolution?.presets ?? [];

  return h(
    "div",
    { class: "sc-panel" },
    title,
    section(
      bar("System (identity + skills)", trace.totals.system, trace.budget.contextWindow),
      bar("History", trace.totals.history, trace.budget.contextWindow),
      h("div", { class: "sc-panel__row" }, h("span", { class: "sc-muted" }, "Reserved for reply"), tok(trace.budget.shares.output)),
      h("div", { class: "sc-panel__row" }, h("span", { class: "sc-muted" }, "Headroom"), h("span", { class: `sc-mono ${trace.headroom < 0 ? "sc-tone--negative" : ""}` }, `${trace.headroom.toLocaleString()} tok`)),
    ),
    trace.warnings.length ? section(trace.warnings.map((w) => h("div", { class: "sc-note sc-note--warning" }, w))) : null,
    section(
      heading("What went in"),
      h(
        "table",
        { class: "sc-table sc-table--compact" },
        h("thead", null, h("tr", null, h("th", null, "Layer"), h("th", null, "Status"), h("th", { style: { textAlign: "right" } }, "Tokens"))),
        h(
          "tbody",
          null,
          trace.entries.map((e, i) =>
            h(
              "tr",
              { key: `${e.id}-${i}`, title: e.detail },
              h("td", null, h("code", { class: "sc-mono" }, e.id)),
              h("td", null, h("span", { class: `sc-pill sc-pill--${TONE[e.status]}` }, e.status)),
              h("td", { class: "sc-mono", style: { textAlign: "right" } }, e.originalTokens && e.originalTokens !== e.tokens ? [h("s", { class: "sc-muted" }, e.originalTokens), ` ${e.tokens}`] : e.tokens),
            ),
          ),
        ),
      ),
    ),
    section(
      heading("Skills loaded this turn"),
      matched.length
        ? h("div", { class: "sc-chips" }, matched.map((id) => h("span", { key: id, class: "sc-pill sc-pill--positive" }, id)))
        : h("p", { class: "sc-muted" }, "None matched — only always-on skills applied."),
    ),
    section(
      heading("Tools exposed ", h("span", { class: "sc-muted" }, `(${presets.join(", ") || "no presets"}${recorded?.length ? " + skill unlocks" : ""})`)),
      h("div", { class: "sc-chips" }, active.map((name) => h("span", { key: name, class: "sc-pill" }, name)), active.length === 0 ? h("span", { class: "sc-muted" }, "None.") : null),
    ),
  );
}

export function mountContextInspector(container: HTMLElement, options: MountContextInspectorOptions): MountHandle<MountContextInspectorOptions> {
  return mount(container, options, (redraw) => ({
    class: "sc-inspectorhost",
    follow: ({ client }) => {
      let seen: unknown;
      const stopStore = client.store.subscribe(() => {
        // Only the run's record is shown: a streamed token changes nothing here.
        const { trace, toolNames } = client.store.get().run;
        const next = `${toolNames?.join()}`;
        if (trace === (seen as { trace?: unknown })?.trace && next === (seen as { names?: string })?.names) return;
        seen = { trace, names: next };
        redraw();
      });
      const stopTools = client.getConfig().tools?.subscribe?.(redraw);
      return () => {
        stopStore();
        stopTools?.();
      };
    },
    changed: (before, after) => before.client !== after.client,
    draw: (current) => view(current.client),
  }));
}
