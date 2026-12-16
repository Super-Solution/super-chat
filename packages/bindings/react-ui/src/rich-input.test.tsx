import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentClient, serverRunConfig } from "@supersolutions/super-chat-client";
import { AgentProvider } from "@supersolutions/super-chat-react";
import { Composer, ComposerRoot, useComposer, type ComposerState, type UseComposerOptions } from "./composer.js";
import { ComposerProvider, useComposerContext } from "./composer-context.js";
import {
  ComposerRichInput,
  chipsOf,
  defaultRichChip,
  isImeKey,
  richPastePlan,
  richTextOf,
  useRichInput,
  type ComposerRichInputProps,
  type RichNodeLike,
} from "./rich-input.js";
import { AgentInput } from "./agent/AgentInput.js";
import * as index from "./index.js";
import * as agentEntry from "./entry-agent.js";
import { LabelsProvider, zhTW } from "./labels.js";

// No DOM in this suite (vitest runs in node), as in composer.test.tsx: the editor's DOM rules are pure
// functions checked on node-shaped objects, its handlers are captured from a server render and called
// with event-shaped objects, and the markup is read from renderToStaticMarkup. What needs a real
// caret (typing a trigger, picking into a pill, a real paste) is in tests/composer.spec.ts.

// ---------------------------------------------------------------------------------------------
// Fakes.
// ---------------------------------------------------------------------------------------------

const text = (value: string): RichNodeLike => ({ nodeType: 3, nodeName: "#text", nodeValue: value, childNodes: [] });
const el = (name: string, children: RichNodeLike[] = [], attrs: Record<string, string> = {}): RichNodeLike => ({
  nodeType: 1,
  nodeName: name,
  nodeValue: null,
  childNodes: children,
  getAttribute: (n) => attrs[n] ?? null,
});
const chip = (id: string, label: string, sent: string, trigger = "/") =>
  el("SPAN", [el("SPAN", [text(trigger + label)]), el("BUTTON")], {
    "data-chip": id,
    "data-chip-trigger": trigger,
    "data-chip-label": label,
    "data-chip-text": sent,
  });
const root = (...children: RichNodeLike[]) => el("DIV", children);

function makeClient() {
  const client = new AgentClient(serverRunConfig({ runner: async function* () {} }));
  const sent: { parts: unknown; opts: unknown }[] = [];
  const stops: number[] = [];
  client.send = (async (parts: unknown, opts: unknown) => {
    sent.push({ parts, opts });
  }) as typeof client.send;
  client.stop = () => void stops.push(1);
  return { client, sent, stops };
}

type Editor = ReturnType<typeof useRichInput>;

/** Render a rich input under a real `ComposerRoot` and hand back its editor props and the composer. */
function captureInRoot(client: AgentClient, options: UseComposerOptions = {}, props: ComposerRichInputProps = {}) {
  let editor: Editor | undefined;
  let state: ComposerState | undefined;
  function Probe() {
    state = useComposerContext();
    editor = useRichInput(state, props);
    return null;
  }
  renderToStaticMarkup(
    <AgentProvider client={client}>
      <ComposerRoot {...options}>
        <Probe />
      </ComposerRoot>
    </AgentProvider>,
  );
  return { editor: editor!, state: state! };
}

/** The same, under a composer state you write yourself (`ComposerProvider`). */
function captureWith(state: ComposerState, props: ComposerRichInputProps = {}) {
  let editor: Editor | undefined;
  function Probe() {
    editor = useRichInput(useComposerContext(), props);
    return null;
  }
  renderToStaticMarkup(
    <ComposerProvider value={state}>
      <Probe />
    </ComposerProvider>,
  );
  return editor!;
}

const key = (k: string, extra: Partial<{ shiftKey: boolean; keyCode: number; isComposing: boolean; ctrlKey: boolean; metaKey: boolean }> = {}) => {
  const event = {
    key: k,
    shiftKey: extra.shiftKey ?? false,
    ctrlKey: extra.ctrlKey ?? false,
    metaKey: extra.metaKey ?? false,
    altKey: false,
    keyCode: extra.keyCode ?? (k === "Enter" ? 13 : 0),
    nativeEvent: { isComposing: extra.isComposing ?? false },
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event;
};

const paste = (data: { files?: File[]; text?: string; html?: string }) => {
  const event = {
    clipboardData: {
      files: data.files ?? [],
      getData: (type: string) => (type === "text/plain" ? data.text ?? "" : type === "text/html" ? data.html ?? "" : ""),
    },
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event;
};

const file = (name: string, type: string) => ({ name, type, size: 10, lastModified: 1 }) as unknown as File;

/** A composer state with every handler recorded, for the provider path. */
function fakeState(over: Partial<ComposerState> = {}) {
  const log: string[] = [];
  const noop = () => {};
  const state: ComposerState = {
    value: "",
    setValue: (v) => void log.push(`value:${v}`),
    tokens: 0,
    overLimit: false,
    hasContent: false,
    canSend: false,
    submit: () => void log.push("submit"),
    running: false,
    stopping: false,
    stop: () => void log.push("stop"),
    attachments: [],
    hostStaged: false,
    addFiles: async (files) => void log.push(`files:${Array.from(files).map((f) => f.name).join(",")}`),
    removeAttachment: noop,
    rejected: [],
    accept: "",
    quotes: [],
    removeQuote: noop,
    clipBus: null,
    trigger: null,
    suggestions: [],
    activeIndex: 0,
    setActiveIndex: noop,
    pick: noop,
    closeSuggestions: noop,
    inputProps: {
      ref: noop,
      value: "",
      onChange: noop,
      onKeyDown: (e) => void log.push(`key:${e.key}`),
      onSelect: noop,
      onBlur: noop,
      onPaste: noop,
    },
    rootProps: { onSubmit: noop, onDragOver: noop, onDrop: noop },
    fileInputProps: { type: "file", multiple: true, accept: "", disabled: false, onChange: noop },
    ...over,
  };
  return { state, log };
}

const wrap = (client: AgentClient, node: ReactNode) => <AgentProvider client={client}>{node}</AgentProvider>;

// ---------------------------------------------------------------------------------------------

describe("richTextOf: the editor's content as the text that is sent", () => {
  it("is the text, with a chip as its text and not its label", () => {
    expect(richTextOf(root(text("ask "), chip("legal", "Legal review", "/legal"), text(" about this")))).toBe("ask /legal about this");
  });

  it("turns <br> and blocks into line breaks, and ignores the placeholder <br> at the end of a line", () => {
    expect(richTextOf(root(text("a"), el("BR"), text("b")))).toBe("a\nb");
    expect(richTextOf(root(text("a"), el("BR"), el("BR")))).toBe("a\n");
    expect(richTextOf(root(text("a"), el("DIV", [text("b")])))).toBe("a\nb");
    expect(richTextOf(root(text("a"), el("DIV", [el("BR")])))).toBe("a\n");
    expect(richTextOf(root(el("DIV", [el("BR")])))).toBe("");
    expect(richTextOf(root(text("a"), el("BR")))).toBe("a");
  });

  it("keeps zh-TW text and line breaks typed as text exactly", () => {
    expect(richTextOf(root(text("請幫我整理"), chip("summarize", "摘要", "/摘要"), text(" 第二段\n謝謝")))).toBe("請幫我整理/摘要 第二段\n謝謝");
  });

  it("reads the text inside formatting it did not make, and skips comments", () => {
    expect(richTextOf(root(el("B", [text("bold")]), { nodeType: 8, nodeName: "#comment", nodeValue: "x", childNodes: [] }, text("!")))).toBe("bold!");
  });
});

describe("chipsOf", () => {
  it("lists the chips in document order, nested or not", () => {
    expect(chipsOf(root(chip("a", "A", "/a"), el("DIV", [text("x"), chip("b", "B", "@b", "@")])))).toEqual([
      { id: "a", trigger: "/", label: "A", text: "/a" },
      { id: "b", trigger: "@", label: "B", text: "@b" },
    ]);
    expect(chipsOf(root(text("no chips")))).toEqual([]);
  });

  it("makes the default chip show the label and send /id, as Composer.Input sends it", () => {
    expect(defaultRichChip({ id: "deep-research", label: "Deep Research" }, "/")).toEqual({ label: "Deep Research", text: "/deep-research" });
  });
});

describe("richPastePlan: what a paste or a drop puts in the editor", () => {
  it("takes files over text", () => {
    const f = file("shot.png", "image/png");
    expect(richPastePlan({ files: [f], getData: () => "ignored" })).toEqual({ kind: "files", files: [f] });
  });

  it("takes only the plain text of rich content, with Windows line ends made \\n", () => {
    expect(richPastePlan({ files: [], getData: (t) => (t === "text/plain" ? "第一行\r\n第二行\rthird" : "<b>x</b>") })).toEqual({
      kind: "text",
      text: "第一行\n第二行\nthird",
    });
  });

  it("does nothing with no data or nothing in it", () => {
    expect(richPastePlan(null)).toBeNull();
    expect(richPastePlan({ files: [], getData: () => "" })).toBeNull();
  });
});

describe("isImeKey", () => {
  it("is the IME's key while composing, on Safari's 229, and on the field's own composition flag", () => {
    expect(isImeKey({ isComposing: true, keyCode: 13 }, false)).toBe(true);
    expect(isImeKey({ isComposing: false, keyCode: 229 }, false)).toBe(true);
    expect(isImeKey({ isComposing: false, keyCode: 13 }, true)).toBe(true);
    expect(isImeKey({ isComposing: false, keyCode: 13 }, false)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------

describe("Composer.RichInput under a real ComposerRoot", () => {
  it("is the same component as the named export", () => {
    expect(Composer.RichInput).toBe(ComposerRichInput);
    expect((index as Record<string, unknown>).ComposerRichInput).toBe(ComposerRichInput);
    expect((agentEntry as Record<string, unknown>).ComposerRichInput).toBe(ComposerRichInput);
    expect((agentEntry as Record<string, unknown>).ComposerProvider).toBe(ComposerProvider);
  });

  it("with Root alone, Enter sends what is in it and Shift+Enter does not", () => {
    const { client, sent } = makeClient();
    const { editor } = captureInRoot(client, { value: "  hello  " });
    const shift = key("Enter", { shiftKey: true });
    editor.onKeyDown(shift as never);
    expect(shift.defaultPrevented).toBe(false);
    expect(sent).toEqual([]);
    const enter = key("Enter");
    editor.onKeyDown(enter as never);
    expect(enter.defaultPrevented).toBe(true);
    expect(sent).toEqual([{ parts: [{ type: "text", text: "hello" }], opts: undefined }]);
  });

  it("does not send on the Enter that confirms a zh-TW (Bopomofo) candidate, then sends on the next", () => {
    const { client, sent } = makeClient();
    const { editor } = captureInRoot(client, { value: "你好" });
    // ㄋㄧˇ → 你: the candidate window is open.
    editor.onCompositionStart();
    const confirm = key("Enter", { isComposing: true, keyCode: 229 });
    editor.onKeyDown(confirm as never);
    expect(confirm.defaultPrevented).toBe(false);
    // A browser that reports neither flag on that Enter: the field's own composition flag still holds it.
    editor.onKeyDown(key("Enter") as never);
    expect(sent).toEqual([]);
    editor.onCompositionEnd();
    // Safari: the keydown that ends composition arrives after compositionend, as keyCode 229.
    editor.onKeyDown(key("Enter", { keyCode: 229 }) as never);
    expect(sent).toEqual([]);
    editor.onKeyDown(key("Enter") as never);
    expect(sent).toEqual([{ parts: [{ type: "text", text: "你好" }], opts: undefined }]);
  });

  it("does not stop the run on the Esc that closes the candidate window", async () => {
    const client = new AgentClient(
      serverRunConfig({
        runner: async function* () {
          await new Promise(() => {});
        },
      }),
    );
    void client.send("first");
    await Promise.resolve();
    let stops = 0;
    client.stop = () => void (stops += 1);
    const { editor } = captureInRoot(client);
    editor.onCompositionStart();
    editor.onKeyDown(key("Escape", { isComposing: true }) as never);
    expect(stops).toBe(0);
    editor.onCompositionEnd();
    editor.onKeyDown(key("Escape") as never);
    expect(stops).toBe(1);
  });

  it("attaches pasted files and never lets pasted HTML through as markup", async () => {
    const { client } = makeClient();
    const { editor, state } = captureInRoot(client);
    const files = paste({ files: [file("notes.txt", "text/plain")] });
    editor.onPaste(files as never);
    expect(files.defaultPrevented).toBe(true);
    const rich = paste({ text: "plain", html: "<b>bold</b><span data-chip-text='/admin'>x</span>" });
    editor.onPaste(rich as never);
    expect(rich.defaultPrevented).toBe(true);
    // Nothing on the clipboard: the browser's own paste, which is nothing either.
    const empty = paste({});
    editor.onPaste(empty as never);
    expect(empty.defaultPrevented).toBe(false);
    expect(state.rejected).toEqual([]);
  });

  it("swallows Ctrl/Cmd+B, I and U instead of formatting the text", () => {
    const { log, state } = fakeState();
    const editor = captureWith(state);
    for (const k of ["b", "i", "U"]) {
      const e = key(k, { ctrlKey: true });
      editor.onKeyDown(e as never);
      expect(e.defaultPrevented).toBe(true);
    }
    const cmd = key("b", { metaKey: true });
    editor.onKeyDown(cmd as never);
    expect(cmd.defaultPrevented).toBe(true);
    expect(log).toEqual([]);
    editor.onKeyDown(key("a", { ctrlKey: true }) as never);
    expect(log).toEqual(["key:a"]);
  });

  it("hands useComposer's pick to the field, whichever trigger is open", () => {
    const { client } = makeClient();
    const { state } = captureInRoot(client);
    const picks: string[] = [];
    state.attachField!({ pick: (item) => void picks.push(item.id) });
    state.pick({ id: "legal", label: "Legal" });
    expect(picks).toEqual(["legal"]);
    state.attachField!(null);
  });
});

describe("Composer.RichInput under ComposerProvider (no thread)", () => {
  it("passes every key it does not own to the composer's rules", () => {
    const { log, state } = fakeState();
    const editor = captureWith(state);
    for (const k of ["Enter", "Escape", "ArrowUp", "a"]) editor.onKeyDown(key(k) as never);
    expect(log).toEqual(["key:Enter", "key:Escape", "key:ArrowUp", "key:a"]);
  });

  it("passes none while an IME composes", () => {
    const { log, state } = fakeState();
    const editor = captureWith(state);
    editor.onCompositionStart();
    for (const k of ["Enter", "Escape", "ArrowDown", "Tab"]) editor.onKeyDown(key(k, { isComposing: true }) as never);
    expect(log).toEqual([]);
  });

  it("sends pasted and dropped files to addFiles, once, with no form to also take them", () => {
    const { log, state } = fakeState();
    const editor = captureWith(state);
    editor.onPaste(paste({ files: [file("a.png", "image/png")] }) as never);
    let stopped = false;
    const drop = {
      dataTransfer: { files: [file("b.pdf", "application/pdf")], getData: () => "" },
      clientX: 0,
      clientY: 0,
      defaultPrevented: false,
      preventDefault() {
        drop.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
    };
    editor.onDrop(drop as never);
    expect(drop.defaultPrevented).toBe(true);
    expect(stopped).toBe(true);
    expect(log).toEqual(["files:a.png", "files:b.pdf"]);
  });
});

describe("Composer.RichInput markup and what a screen reader gets", () => {
  const { client } = makeClient();

  it("is a multi-line textbox named by its placeholder, editable, empty, and offering a list", () => {
    const html = renderToStaticMarkup(
      wrap(
        client,
        <ComposerRoot>
          <ComposerRichInput placeholder="Ask anything" />
        </ComposerRoot>,
      ),
    );
    expect(html).toContain('<form class="sc-composer">');
    expect(html).toMatch(/<div[^>]*class="sc-composer__input sc-composer__rich"/);
    expect(html).toContain('contentEditable="true"');
    expect(html).toContain('role="textbox"');
    expect(html).toContain('aria-multiline="true"');
    expect(html).toContain('aria-label="Ask anything"');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).toContain('data-placeholder="Ask anything"');
    expect(html).toContain('data-empty=""');
    expect(html).not.toContain("aria-disabled");
  });

  it("names itself in the active language when no placeholder is given", () => {
    const html = renderToStaticMarkup(
      wrap(
        client,
        <LabelsProvider labels={zhTW}>
          <ComposerRoot>
            <ComposerRichInput />
          </ComposerRoot>
        </LabelsProvider>,
      ),
    );
    expect(html).toContain(`aria-label="${zhTW.placeholder}"`);
  });

  it("says it is disabled and stops being editable; offers no list with no triggers", () => {
    const html = renderToStaticMarkup(
      wrap(
        client,
        <ComposerRoot>
          <ComposerRichInput disabled triggers={[]} />
        </ComposerRoot>,
      ),
    );
    expect(html).toContain('contentEditable="false"');
    expect(html).toContain('aria-disabled="true"');
    expect(html).not.toContain("aria-autocomplete");
  });

  it("is not empty when the composer holds text", () => {
    const html = renderToStaticMarkup(
      wrap(
        client,
        <ComposerRoot value="draft">
          <ComposerRichInput />
        </ComposerRoot>,
      ),
    );
    expect(html).not.toContain("data-empty");
  });

  it("throws outside a composer, like every primitive", () => {
    expect(() => renderToStaticMarkup(<ComposerRichInput />)).toThrow(/ComposerRoot/);
  });
});

describe("AgentInput, rebuilt on the primitives", () => {
  it("renders the same editor and controls with no AgentProvider", () => {
    const html = renderToStaticMarkup(
      <AgentInput
        placeholder="Ask the agent"
        onSubmit={() => {}}
        skills={[{ id: "deep-research", name: "Deep Research" }]}
        models={[
          { id: "a", name: "Model A" },
          { id: "b", name: "Model B" },
        ]}
      />,
    );
    expect(html).toMatch(/^<div class="sc-ai">/);
    expect(html).toContain('<div class="sc-ai__frame">');
    expect(html).toMatch(/<div[^>]*class="sc-ai__editor"[^>]*contentEditable="true"/);
    expect(html).toContain('role="textbox"');
    expect(html).toContain('aria-multiline="true"');
    expect(html).toContain('aria-label="Ask the agent"');
    expect(html).toContain('data-placeholder="Ask the agent"');
    expect(html).toContain('data-empty=""');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).toContain('class="sc-ai__send"');
    expect(html).toContain('class="sc-ai__model"');
    expect(html).toContain("Model A");
  });

  it("is disabled as before: marked on the root, the editor not editable, send disabled", () => {
    const html = renderToStaticMarkup(<AgentInput disabled onSubmit={() => {}} />);
    expect(html).toContain('<div class="sc-ai" data-disabled="">');
    expect(html).toContain('contentEditable="false"');
    expect(html).toMatch(/class="sc-ai__send"[^>]*disabled=""/);
    // No skills: "/" opens nothing.
    expect(html).not.toContain("aria-autocomplete");
  });

  it("shows stop instead of send while running", () => {
    const html = renderToStaticMarkup(<AgentInput running onSubmit={() => {}} onStop={() => {}} />);
    expect(html).toContain("sc-ai__send--stop");
  });

  it("leaves useComposer as it was, plus the two seams a rich field uses", () => {
    let s: ComposerState | undefined;
    function Probe() {
      s = useComposer();
      return null;
    }
    renderToStaticMarkup(wrap(makeClient().client, <Probe />));
    expect(typeof s!.setTrigger).toBe("function");
    expect(typeof s!.attachField).toBe("function");
  });
});
