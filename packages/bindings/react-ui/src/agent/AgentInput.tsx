"use client";

// The agent composer: a rich prompt input with skill pills, a slash palette,
// attachments, a model picker and an optional "improve this prompt" step.
//
// Deprecated in favour of the composer primitives, and built on them: the
// editor is `Composer.RichInput` (a contenteditable, because skill pills have
// to sit inline with the text and delete as a unit), fed by a composer state
// made from this component's props through `ComposerProvider`, and the keys go
// through the composer's own rules (`composerKeyAction`). What is left here is
// the layout: the "+" menu, the palette, the model picker and "improve".

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { useLabels } from "../labels.js";
import type { SuggestItem, TriggerState } from "../Autocomplete.js";
import { composerKeyAction, type ComposerField, type ComposerRichField, type ComposerState } from "../composer.js";
import { ComposerProvider } from "../composer-context.js";
import { ComposerRichInput, type RichInputHandle } from "../rich-input.js";

/* ── icons ────────────────────────────────────────────────────────────────── */

const s = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

const IconPlus = () => (
  <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
    <path d="M12 5v14M5 12h14" {...s} />
  </svg>
);
const IconArrowUp = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
    <path d="M12 19V5M5 12l7-7 7 7" {...s} strokeWidth={2} />
  </svg>
);
const IconStop = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
    <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
  </svg>
);
const IconPaperclip = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
    <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" {...s} />
  </svg>
);
const IconImage = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="2" {...s} />
    <circle cx="8.5" cy="8.5" r="1.5" {...s} />
    <path d="m21 15-5-5L5 21" {...s} />
  </svg>
);
const IconBook = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
    <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z" {...s} />
  </svg>
);
const IconChevronRight = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
    <path d="m9 18 6-6-6-6" {...s} />
  </svg>
);
const IconCheck = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
    <path d="m4.5 12.75 6 6 9-13.5" {...s} strokeWidth={2} />
  </svg>
);
const IconX = () => (
  <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
    <path d="M18 6 6 18M6 6l12 12" {...s} strokeWidth={1.5} />
  </svg>
);
const IconSparkle = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
    <path d="M12 3.5 13.7 9l5.5 1.7-5.5 1.7L12 18l-1.7-5.6L4.8 10.7 10.3 9 12 3.5Z" {...s} />
  </svg>
);

/* ── types ────────────────────────────────────────────────────────────────── */

export interface AgentModel {
  id: string;
  name: string;
  desc?: string;
  context?: string;
  icon?: ReactNode;
}

export interface AgentSkill {
  id: string;
  name: string;
  desc?: string;
}

export interface AgentAttachment {
  id: string;
  name: string;
  kind: "image" | "file";
}

export interface AgentInputProps {
  placeholder?: string;
  disabled?: boolean;
  /** True while a turn is running — the send button becomes a stop button. */
  running?: boolean;
  onSubmit: (text: string, meta: { skills: string[]; model?: string }) => void;
  onStop?: () => void;

  models?: AgentModel[];
  model?: string;
  onModelChange?: (id: string) => void;

  /** Offered by the "+" menu and the "/" palette. */
  skills?: AgentSkill[];

  attachments?: AgentAttachment[];
  onAttach?: (file: File, kind: "image" | "file") => void | Promise<void>;
  onRemoveAttachment?: (id: string) => void;

  /**
   * Rewrite the draft into a better prompt. The integration seam: resolve to
   * the improved text and honour the AbortSignal so an in-flight call can be
   * cancelled. Without it the enhance affordance is not rendered.
   */
  onEnhance?: (prompt: string, signal?: AbortSignal) => Promise<string>;
}

const SLASH = ["/"];
const NO_TRIGGERS: string[] = [];
const noop = () => {};

/** A skill pill shows `/name` and puts `/name` in the submitted text, as this input always has. */
const skillChip = (item: SuggestItem) => ({ label: item.label, text: `/${item.label}` });

/* ── component ────────────────────────────────────────────────────────────── */

/**
 * The agent composer with skill pills, a "+" menu, a model picker and an "improve" step, driven by
 * props rather than a thread.
 *
 * @deprecated Build the composer from the primitives instead: `Composer.Root` with
 * `Composer.RichInput` (the same pill editor), `Composer.Suggest`, `Composer.Send` and
 * `Composer.Stop`, or `ComposerProvider` to drive them from your own state. `AgentInput` is now those
 * primitives in this layout and stays exported, unchanged, until a major release removes it.
 */
export function AgentInput({
  placeholder: givenPlaceholder,
  disabled = false,
  running = false,
  onSubmit,
  onStop,
  models,
  model,
  onModelChange,
  skills = [],
  attachments = [],
  onAttach,
  onRemoveAttachment,
  onEnhance,
}: AgentInputProps) {
  const labels = useLabels();
  const placeholder = givenPlaceholder ?? labels.placeholder;
  const [value, setValue] = useState("");
  const [phase, setPhase] = useState<"idle" | "enhancing" | "enhanced">("idle");
  const [menuOpen, setMenuOpen] = useState(false);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);

  // Slash palette state: the editor reports the open "/" token, this input filters its skills.
  const [trigger, setTrigger] = useState<TriggerState>(null);
  const [slashIndex, setSlashIndex] = useState(0);

  const rootRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const editor = useRef<RichInputHandle>(null);
  const attachKind = useRef<"image" | "file">("file");
  const preEnhance = useRef("");
  const abortRef = useRef<AbortController | null>(null);
  // The editor's pick, handed over through the composer state. Stable, so the editor attaches once.
  const field = useRef<ComposerRichField | null>(null);
  const [attachField] = useState(() => (f: ComposerRichField | null) => {
    field.current = f;
  });

  const hasText = value.trim().length > 0;
  const enhancing = phase === "enhancing";
  const canSend = (hasText || attachments.length > 0) && !enhancing && !disabled;
  const slashOpen = trigger !== null;
  const slashQuery = trigger?.query ?? "";
  const slashResults = slashOpen ? skills.filter((sk) => sk.name.toLowerCase().includes(slashQuery.toLowerCase())) : [];
  const activeModel = models?.find((m) => m.id === model) ?? models?.[0];

  const closeSlash = () => {
    setTrigger(null);
    setSlashIndex(0);
  };

  // One outside-click listener for every popover, so opening one closes the rest.
  useEffect(() => {
    if (!menuOpen && !modelOpen && !slashOpen) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      setMenuOpen(false);
      setSkillsOpen(false);
      setModelOpen(false);
      closeSlash();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [menuOpen, modelOpen, slashOpen]);

  useEffect(() => () => abortRef.current?.abort(), []);

  /* ── actions ───────────────────────────────────────────────────────────── */

  const submit = () => {
    if (!canSend) return;
    const picked = (editor.current?.chips() ?? []).map((c) => c.id);
    const text = value.trim();
    // Clearing `value` clears the editor: it writes back any value it did not write itself.
    setValue("");
    setPhase("idle");
    onSubmit(text, { skills: picked, model });
  };

  const pickSkill = (sk: AgentSkill) => {
    field.current?.pick({ id: sk.id, label: sk.name, hint: sk.desc }, trigger);
    closeSlash();
  };

  /** From the "+" menu: use the live caret, else the last one, else append. */
  const addSkillFromMenu = (skill: AgentSkill) => {
    editor.current?.insertChip({ id: skill.id, trigger: "/", ...skillChip({ id: skill.id, label: skill.name }) });
    setMenuOpen(false);
    setSkillsOpen(false);
  };

  const runEnhance = () => {
    if (!onEnhance || !hasText) return;
    if (phase === "enhanced") {
      // Second click reverts — an improved prompt the user dislikes must be
      // one click away from the words they actually wrote.
      editor.current?.setText(preEnhance.current);
      setPhase("idle");
      return;
    }
    preEnhance.current = value;
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase("enhancing");
    void onEnhance(preEnhance.current, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        editor.current?.setText(next);
        setPhase("enhanced");
      })
      .catch(() => {
        if (!controller.signal.aborted) setPhase("idle");
      });
  };

  const cancelEnhance = () => {
    abortRef.current?.abort();
    setPhase("idle");
  };

  const pickFile = (kind: "image" | "file") => {
    attachKind.current = kind;
    if (fileRef.current) {
      fileRef.current.accept = kind === "image" ? "image/*" : "";
      fileRef.current.click();
    }
    setMenuOpen(false);
  };

  // The composer's key rules, applied to this input's state: the palette owns the arrows, Enter, Tab
  // and Esc while it has matches; Enter sends; an IME's Enter or Esc does neither.
  const onKeyDown = (e: ReactKeyboardEvent<ComposerField>) => {
    const action = composerKeyAction(
      { key: e.key, shiftKey: e.shiftKey, keyCode: e.keyCode, isComposing: e.nativeEvent?.isComposing },
      { menuOpen: slashResults.length > 0, menuLength: slashResults.length, activeIndex: slashIndex, running, empty: !value },
    );
    // No history to recall from: ArrowUp stays a cursor key.
    if (!action || action.type === "recall") return;
    if (action.type === "stop") {
      if (!onStop) return;
      e.preventDefault();
      onStop();
      return;
    }
    e.preventDefault();
    if (action.type === "menu-move") setSlashIndex(action.index);
    else if (action.type === "menu-pick") {
      const picked = slashResults[action.index];
      if (picked) pickSkill(picked);
    } else if (action.type === "menu-close") closeSlash();
    else if (action.type === "submit") submit();
  };

  // What the primitives read. Only the parts the rich input uses are live; this input draws its own
  // chips, palette and buttons, so attachments, quotes and files have no composer-side state.
  const composer: ComposerState = {
    value,
    setValue: (next) => {
      setValue(next);
      // Editing an improved prompt makes it the user's own again.
      if (phase === "enhanced") setPhase("idle");
    },
    tokens: 0,
    overLimit: false,
    hasContent: hasText || attachments.length > 0,
    canSend,
    submit,
    running,
    stopping: false,
    stop: () => onStop?.(),
    attachments: [],
    hostStaged: true,
    addFiles: async (files) => {
      if (!onAttach) return;
      for (const f of Array.from(files)) await onAttach(f, f.type.startsWith("image/") ? "image" : "file");
    },
    removeAttachment: noop,
    rejected: [],
    accept: "",
    quotes: [],
    removeQuote: noop,
    clipBus: null,
    trigger,
    suggestions: slashResults.map((sk) => ({ id: sk.id, label: sk.name, hint: sk.desc })),
    activeIndex: slashIndex,
    setActiveIndex: setSlashIndex,
    pick: (item) => {
      const sk = skills.find((s) => s.id === item.id);
      if (sk) pickSkill(sk);
    },
    closeSuggestions: closeSlash,
    setTrigger: (next) => {
      // A changed query re-ranks the list, so the highlight goes back to the top.
      if ((next?.query ?? "") !== slashQuery) setSlashIndex(0);
      setTrigger(next);
    },
    attachField,
    inputProps: { ref: noop, value, onChange: noop, onKeyDown, onSelect: noop, onBlur: noop, onPaste: noop },
    rootProps: { onSubmit: (e) => e.preventDefault(), onDragOver: noop, onDrop: noop },
    fileInputProps: { type: "file", multiple: true, accept: "", disabled, onChange: noop },
  };

  /* ── render ────────────────────────────────────────────────────────────── */

  return (
    <ComposerProvider value={composer}>
      <div className="sc-ai" ref={rootRef} data-disabled={disabled ? "" : undefined}>
        {attachments.length ? (
          <div className="sc-ai__attachments">
            {attachments.map((a) => (
              <span key={a.id} className="sc-ai__chip">
                <span className="sc-ai__chip-icon">{a.kind === "image" ? <IconImage /> : <IconPaperclip />}</span>
                <span className="sc-ai__chip-name">{a.name}</span>
                {onRemoveAttachment ? (
                  <button
                    type="button"
                    className="sc-ai__chip-x"
                    aria-label={labels.removeAttachment(a.name)}
                    onClick={() => onRemoveAttachment(a.id)}
                  >
                    <IconX />
                  </button>
                ) : null}
              </span>
            ))}
          </div>
        ) : null}

        <div className="sc-ai__frame">
          <ComposerRichInput
            className="sc-ai__editor"
            placeholder={placeholder}
            disabled={disabled}
            triggers={skills.length ? SLASH : NO_TRIGGERS}
            chip={skillChip}
            handleRef={editor}
          />

          {slashOpen && slashResults.length ? (
            <div className="sc-ai__palette" role="listbox" aria-label={labels.skills}>
              {slashResults.map((sk, i) => (
                <button
                  type="button"
                  key={sk.id}
                  role="option"
                  aria-selected={i === slashIndex}
                  className={"sc-ai__paletteitem" + (i === slashIndex ? " sc-ai__paletteitem--on" : "")}
                  onMouseEnter={() => setSlashIndex(i)}
                  // mousedown, not click: the editor must not lose its selection
                  // before we can replace the "/query" token.
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pickSkill(sk);
                  }}
                >
                  <span className="sc-ai__palettename">/{sk.name}</span>
                  {sk.desc ? <span className="sc-ai__palettedesc">{sk.desc}</span> : null}
                </button>
              ))}
            </div>
          ) : null}

          <div className="sc-ai__bar">
            <div className="sc-ai__left">
              <div className="sc-ai__menuwrap">
                <button
                  type="button"
                  className="sc-ai__icon"
                  aria-label={labels.add}
                  aria-expanded={menuOpen}
                  disabled={disabled}
                  onClick={() => {
                    setMenuOpen((o) => !o);
                    setSkillsOpen(false);
                    setModelOpen(false);
                  }}
                >
                  <IconPlus />
                </button>
                {menuOpen ? (
                  <div className="sc-ai__menu" role="menu">
                    {onAttach ? (
                      <>
                        <button type="button" className="sc-ai__menuitem" role="menuitem" onClick={() => pickFile("file")}>
                          <IconPaperclip />
                          <span>{labels.attachFile}</span>
                        </button>
                        <button type="button" className="sc-ai__menuitem" role="menuitem" onClick={() => pickFile("image")}>
                          <IconImage />
                          <span>{labels.attachImage}</span>
                        </button>
                      </>
                    ) : null}
                    {skills.length ? (
                      <div
                        className="sc-ai__submenuwrap"
                        onMouseEnter={() => setSkillsOpen(true)}
                        onMouseLeave={() => setSkillsOpen(false)}
                      >
                        <button
                          type="button"
                          className="sc-ai__menuitem"
                          role="menuitem"
                          aria-expanded={skillsOpen}
                          onClick={() => setSkillsOpen((o) => !o)}
                        >
                          <IconBook />
                          <span>{labels.skills}</span>
                          <span className="sc-ai__menuchevron">
                            <IconChevronRight />
                          </span>
                        </button>
                        {skillsOpen ? (
                          <div className="sc-ai__submenu" role="menu">
                            {skills.map((sk) => (
                              <button
                                type="button"
                                key={sk.id}
                                className="sc-ai__menuitem"
                                role="menuitem"
                                onClick={() => addSkillFromMenu(sk)}
                              >
                                <span>{sk.name}</span>
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {models && models.length > 1 ? (
                <div className="sc-ai__menuwrap">
                  <button
                    type="button"
                    className="sc-ai__model"
                    aria-expanded={modelOpen}
                    disabled={disabled}
                    onClick={() => {
                      setModelOpen((o) => !o);
                      setMenuOpen(false);
                    }}
                  >
                    {activeModel?.icon}
                    <span>{activeModel?.name ?? labels.model}</span>
                  </button>
                  {modelOpen ? (
                    <div className="sc-ai__menu sc-ai__menu--wide" role="menu">
                      {models.map((m) => (
                        <button
                          type="button"
                          key={m.id}
                          className="sc-ai__modelitem"
                          role="menuitemradio"
                          aria-checked={m.id === activeModel?.id}
                          onClick={() => {
                            onModelChange?.(m.id);
                            setModelOpen(false);
                          }}
                        >
                          <span className="sc-ai__modelhead">
                            {m.icon}
                            <span className="sc-ai__modelname">{m.name}</span>
                            {m.id === activeModel?.id ? (
                              <span className="sc-ai__modelcheck">
                                <IconCheck />
                              </span>
                            ) : null}
                          </span>
                          {m.desc ? <span className="sc-ai__modeldesc">{m.desc}</span> : null}
                          {m.context ? <span className="sc-ai__modelctx">{m.context}</span> : null}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="sc-ai__right">
              {onEnhance && (hasText || enhancing) ? (
                enhancing ? (
                  <button type="button" className="sc-ai__enhance sc-ai__enhance--busy" onClick={cancelEnhance}>
                    <span className="sc-spinner" aria-hidden />
                    <span>{labels.cancel}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className={"sc-ai__enhance" + (phase === "enhanced" ? " sc-ai__enhance--on" : "")}
                    onClick={runEnhance}
                    title={phase === "enhanced" ? labels.revertHint : labels.improveHint}
                  >
                    <IconSparkle />
                    <span>{phase === "enhanced" ? labels.revert : labels.improve}</span>
                  </button>
                )
              ) : null}

              {running ? (
                <button type="button" className="sc-ai__send sc-ai__send--stop" onClick={onStop} aria-label={labels.stop}>
                  <IconStop />
                </button>
              ) : (
                <button
                  type="button"
                  className="sc-ai__send"
                  onClick={submit}
                  disabled={!canSend}
                  aria-label={labels.send}
                >
                  <IconArrowUp />
                </button>
              )}
            </div>
          </div>
        </div>

        <input
          ref={fileRef}
          type="file"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void onAttach?.(file, attachKind.current);
          }}
        />
      </div>
    </ComposerProvider>
  );
}
