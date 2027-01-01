// Cards that wait for the person: choice, form, confirm, edit review, and the email draft.

import { buildEml, buildMailto, emlFilename, type ChoiceCard, type ConfirmCard, type EditReviewCard, type EmailCard, type FormCard, type FormField } from "@supersolutions/super-harness-core";
import { formatValue, toneClass } from "@supersolutions/super-chat-ui-core";
import { h, view, type VNode } from "../dom.js";
import { actions, body, button, copyText, download, footnote, header, prompt, root, value, type CardProps } from "../card.js";

export const choice = view<CardProps<ChoiceCard>, { selected: string[]; submitted: string[] | null }>({
  state: () => ({ selected: [], submitted: null }),
  render: ({ env, spec, card, respond, answered }, state, api) => {
    const recorded = card.action?.type === "select" ? ((card.action.value as { selected?: string[] })?.selected ?? []) : null;
    const done = Boolean(answered) || state.submitted !== null || card.action != null;
    const base = { cardId: card.id, callId: card.callId, kind: "choice" as const };
    const submit = (ids: string[]) => {
      if (done || !ids.length) return;
      state.submitted = ids;
      api.redraw();
      respond?.({ ...base, type: "select", value: { selected: ids } });
    };
    const toggle = (id: string) => {
      if (done) return;
      state.selected = spec.multiple ? (state.selected.includes(id) ? state.selected.filter((x) => x !== id) : [...state.selected, id]) : [id];
      api.redraw();
    };
    return root(
      { interactive: true, waiting: !done },
      header(spec.title),
      spec.prompt ? prompt(spec.prompt) : null,
      body(
        "sc-choices",
        { role: spec.multiple ? "group" : "radiogroup" },
        spec.options.map((option) => {
          const on = (recorded ?? state.submitted ?? state.selected).includes(option.id);
          return h(
            "button",
            {
              key: option.id,
              type: "button",
              class: on ? "sc-choice sc-choice--selected" : "sc-choice",
              disabled: done || Boolean(option.disabled),
              title: option.disabled ? option.disabledReason : undefined,
              "aria-pressed": on,
              onClick: () => (spec.multiple ? toggle(option.id) : submit([option.id])),
            },
            option.imageUrl ? h("img", { class: "sc-choice__img", src: option.imageUrl, alt: "", loading: "lazy" }) : null,
            h(
              "span",
              { class: "sc-choice__body" },
              h("span", { class: "sc-choice__label" }, option.label),
              option.description ? h("span", { class: "sc-muted sc-choice__desc" }, option.description) : null,
              option.disabled && option.disabledReason ? h("span", { class: "sc-choice__desc sc-tone--warning" }, option.disabledReason) : null,
            ),
            option.meta?.length
              ? h(
                  "span",
                  { class: "sc-choice__meta" },
                  option.meta.map((m) => h("span", { class: "sc-choice__metaitem" }, h("span", { class: "sc-muted" }, m.label), h("strong", null, value(env, m.value, m.format)))),
                )
              : null,
          );
        }),
      ),
      spec.multiple && !done
        ? actions(
            button(env.labels.confirmSelection(state.selected.length), () => submit(state.selected), "sc-btn--primary", { disabled: !state.selected.length }),
            button(env.labels.skip, () => {
              state.submitted = [];
              api.redraw();
              respond?.({ ...base, type: "cancel" });
            }, "sc-btn--ghost"),
          )
        : null,
      done ? footnote(card.action?.type === "cancel" || card.action?.type === "dismiss" ? env.labels.skipped : env.labels.answered) : null,
    );
  },
});

const initialValues = (fields: FormField[]): Record<string, unknown> =>
  Object.fromEntries(
    fields.map((f) => [
      f.name,
      f.type === "boolean" ? (f.value ?? false) : f.type === "number" ? (f.value ?? "") : f.type === "select" ? (f.value ?? f.options[0]?.value ?? "") : (f.value ?? ""),
    ]),
  );

export const form = view<CardProps<FormCard>, { values: Record<string, unknown>; submitted: boolean }>({
  state: ({ spec }) => ({ values: initialValues(spec.fields), submitted: false }),
  render: ({ env, spec, card, respond, answered }, state, api) => {
    const recorded = card.action?.type === "submit" ? (card.action.value as Record<string, unknown> | undefined) : undefined;
    const done = Boolean(answered) || state.submitted || card.action != null;
    const shown = recorded ?? state.values;
    const missing = spec.fields.filter((f) => "required" in f && f.required && (state.values[f.name] === "" || state.values[f.name] == null));
    const base = { cardId: card.id, callId: card.callId, kind: "form" as const };
    const set = (name: string, v: unknown) => {
      state.values = { ...state.values, [name]: v };
      api.redraw();
    };
    const text = (f: FormField) => String(shown[f.name] ?? "");
    const control = (f: FormField): VNode => {
      if (f.type === "textarea") {
        return h("textarea", { class: "sc-input", rows: 3, disabled: done, placeholder: f.placeholder, value: text(f), onInput: (e: Event) => set(f.name, (e.target as HTMLTextAreaElement).value) });
      }
      if (f.type === "select") {
        return h(
          "select",
          { class: "sc-input", disabled: done, value: text(f), onChange: (e: Event) => set(f.name, (e.target as HTMLSelectElement).value) },
          f.options.map((o) => h("option", { value: o.value }, o.label)),
        );
      }
      if (f.type === "boolean") {
        return h("input", { type: "checkbox", disabled: done, checked: Boolean(shown[f.name]), onChange: (e: Event) => set(f.name, (e.target as HTMLInputElement).checked) });
      }
      return h(
        "span",
        { class: "sc-input-group" },
        h("input", {
          class: "sc-input",
          type: f.type === "number" ? "number" : "text",
          disabled: done,
          placeholder: "placeholder" in f ? f.placeholder : undefined,
          min: f.type === "number" ? f.min : undefined,
          max: f.type === "number" ? f.max : undefined,
          step: f.type === "number" ? f.step : undefined,
          value: text(f),
          onInput: (e: Event) => set(f.name, (e.target as HTMLInputElement).value),
        }),
        f.type === "number" && f.suffix ? h("span", { class: "sc-input-group__suffix" }, f.suffix) : null,
      );
    };
    return root(
      {
        tag: "form",
        interactive: true,
        waiting: !done,
        onSubmit: (e: Event) => {
          e.preventDefault();
          if (done || missing.length) return;
          state.submitted = true;
          api.redraw();
          const sent: Record<string, unknown> = { ...state.values };
          for (const f of spec.fields) if (f.type === "number" && sent[f.name] !== "") sent[f.name] = Number(sent[f.name]);
          respond?.({ ...base, type: "submit", value: sent });
        },
      },
      header(spec.title),
      spec.description ? prompt(spec.description) : null,
      body(
        "sc-form",
        {},
        spec.fields.map((f) =>
          h(
            "label",
            { key: f.name, class: "sc-field" },
            h("span", { class: "sc-field__label" }, f.label, "required" in f && f.required ? h("span", { class: "sc-tone--negative" }, " *") : null),
            control(f),
          ),
        ),
      ),
      done
        ? footnote(card.action?.type === "cancel" ? "Cancelled." : "Submitted.")
        : actions(
            h("button", { type: "submit", class: "sc-btn sc-btn--primary", disabled: missing.length > 0 }, spec.submitLabel ?? env.labels.submit),
            button(env.labels.cancel, () => {
              state.submitted = true;
              api.redraw();
              respond?.({ ...base, type: "cancel" });
            }, "sc-btn--ghost"),
            missing.length ? h("span", { class: "sc-muted" }, `${missing.length} required field(s) left.`) : null,
          ),
    );
  },
});

export const confirm = view<CardProps<ConfirmCard>, { local: "confirm" | "cancel" | null }>({
  state: () => ({ local: null }),
  render: ({ env, spec, card, respond, answered }, state, api) => {
    const decision = card.action?.type === "confirm" ? "confirm" : card.action ? "cancel" : state.local;
    const done = Boolean(answered) || decision !== null;
    const decide = (type: "confirm" | "cancel") => {
      if (done) return;
      state.local = type;
      api.redraw();
      respond?.({ cardId: card.id, callId: card.callId, kind: "confirm", type, value: type === "confirm" ? { confirmed: true } : undefined });
    };
    return root(
      { interactive: true, waiting: !done, danger: spec.danger, class: "sc-confirm" },
      spec.description ? h("p", { class: "sc-confirm__what" }, spec.description) : null,
      spec.summary?.length
        ? body(
            "sc-kv sc-confirm__details",
            { tag: "dl" },
            spec.summary.map((row) => h("div", { class: "sc-kv__row" }, h("dt", null, row.label), h("dd", { class: `${row.mono ? "sc-mono" : ""}${toneClass(row.tone)}` }, formatValue(row.value)))),
          )
        : null,
      h("p", { class: "sc-confirm__question" }, spec.title),
      done
        ? footnote(
            decision === "confirm" ? env.labels.confirmed : decision === "cancel" ? env.labels.declined : env.labels.answered,
            decision === "confirm" ? "positive" : decision === "cancel" ? "warning" : undefined,
          )
        : actions(
            button(spec.confirmLabel ?? env.labels.confirm, () => decide("confirm"), spec.danger ? "sc-btn--danger" : "sc-btn--primary"),
            button(spec.cancelLabel ?? env.labels.cancel, () => decide("cancel"), "sc-btn--ghost"),
          ),
    );
  },
});

export const editReview = view<CardProps<EditReviewCard>, { accepted: Set<number> }>({
  state: ({ spec }) => ({ accepted: new Set(spec.hunks.map((x) => x.index)) }),
  render: ({ env, spec, card, respond, answered }, state, api) => {
    const recorded = (card.action?.value as { accepted?: number[] } | undefined)?.accepted;
    const done = Boolean(answered) || card.action !== undefined;
    const shown = recorded ? new Set(recorded) : state.accepted;
    const answer = (indices: number[]) => {
      if (!done) respond?.({ cardId: card.id, callId: card.callId, kind: "editreview", type: "submit", value: { accepted: indices } });
    };
    const toggle = (index: number) => {
      const next = new Set(state.accepted);
      if (!next.delete(index)) next.add(index);
      state.accepted = next;
      api.redraw();
    };
    const lines = (kind: "del" | "add", sign: string, list: string[]) =>
      list.map((line) => h("div", { class: `sc-hunk__line sc-hunk__line--${kind}` }, h("span", { class: "sc-hunk__sign", "aria-hidden": true }, sign), h("span", { class: "sc-hunk__text" }, line || " ")));
    return root(
      { interactive: true, waiting: !done, class: "sc-editreview" },
      header([spec.title, h("span", { class: "sc-editreview__rev sc-mono" }, ` v${spec.revision}`)], h("span", { class: "sc-pill" }, `${shown.size}/${spec.hunks.length} ${done ? "applied" : "selected"}`)),
      spec.summary ? prompt(spec.summary) : null,
      body(
        "sc-hunks",
        { tag: "ul" },
        spec.hunks.map((hunk) => {
          const on = shown.has(hunk.index);
          return h(
            "li",
            { key: hunk.index, class: on ? "sc-hunk" : "sc-hunk sc-hunk--off" },
            h("label", { class: "sc-hunk__head" }, h("input", { type: "checkbox", checked: on, disabled: done, onChange: () => toggle(hunk.index) }), h("span", { class: "sc-hunk__where sc-mono" }, `block ${hunk.block}`)),
            h(
              "div",
              { class: "sc-hunk__body sc-mono" },
              lines("del", "−", hunk.removed ?? []),
              lines("add", "+", hunk.added ?? []),
              (hunk.added ?? []).length === 0 ? h("div", { class: "sc-hunk__note" }, "removed") : null,
            ),
          );
        }),
      ),
      actions(
        button(
          state.accepted.size === spec.hunks.length
            ? spec.hunks.length === 1
              ? env.labels.applyChange
              : env.labels.applyAll
            : env.labels.applySome(state.accepted.size, spec.hunks.length),
          () => answer([...state.accepted].sort((a, b) => a - b)),
          "sc-btn--primary",
          { disabled: done || state.accepted.size === 0 },
        ),
        button(env.labels.rejectAll, () => answer([]), "", { disabled: done }),
      ),
    );
  },
});

const addresses = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);

export const email = view<CardProps<EmailCard>, { to: string; cc: string; subject: string; body: string; copy: "idle" | "copied" | "failed" }>({
  state: ({ spec }) => ({ to: spec.to.join(", "), cc: (spec.cc ?? []).join(", "), subject: spec.subject, body: spec.body, copy: "idle" }),
  render: ({ env }, state, api) => {
    const edited: EmailCard = {
      kind: "email",
      to: addresses(state.to),
      ...(addresses(state.cc).length ? { cc: addresses(state.cc) } : {}),
      subject: state.subject,
      body: state.body,
    };
    const mailto = buildMailto(edited);
    const set = (name: "to" | "cc" | "subject" | "body") => (e: Event) => {
      state[name] = (e.target as HTMLInputElement).value;
      api.redraw();
    };
    const row = (label: string, name: "to" | "cc" | "subject", placeholder?: string) =>
      h("label", { class: "sc-email__row" }, h("span", { class: "sc-email__label" }, label), h("input", { class: "sc-input", value: state[name], placeholder, onInput: set(name) }));
    return root(
      { class: "sc-email" },
      body("sc-email__fields", {}, row(env.labels.emailTo, "to"), row(env.labels.emailCc, "cc", "—"), row(env.labels.emailSubject, "subject")),
      h("textarea", { class: "sc-email__body sc-input", "aria-label": env.labels.emailBody, rows: 8, value: state.body, onInput: set("body") }),
      mailto.mayTruncate ? h("div", { class: "sc-callout sc-callout--warning sc-email__warn" }, h("div", { class: "sc-callout__body" }, env.labels.emailTooLong(mailto.length))) : null,
      actions(
        button(env.labels.emailDownload, () => download(buildEml(edited), emlFilename(edited), "message/rfc822"), "sc-btn--primary"),
        h("a", { class: mailto.mayTruncate ? "sc-btn sc-btn--ghost" : "sc-btn", href: mailto.href, title: env.labels.emailOpens }, env.labels.emailOpenMail),
        button(state.copy === "copied" ? env.labels.copied : state.copy === "failed" ? env.labels.copyFailed : env.labels.copy, () => {
          void copyText(`Subject: ${state.subject}\n\n${state.body}`).then((ok) => {
            state.copy = ok ? "copied" : "failed";
            api.redraw();
            setTimeout(() => {
              state.copy = "idle";
              api.redraw();
            }, 1500);
          });
        }, "sc-btn--ghost"),
      ),
    );
  },
});
