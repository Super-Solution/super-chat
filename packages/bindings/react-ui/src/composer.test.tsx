import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContentPart, ContextClip, DocumentQuoteRef } from "@supersolutions/super-harness-core";
import { AgentClient, serverRunConfig } from "@supersolutions/super-chat-client";
import { AgentProvider } from "@supersolutions/super-chat-react";
import {
  Composer,
  ComposerAttachButton,
  ComposerAttachments,
  ComposerClips,
  ComposerInput,
  ComposerModelPicker,
  ComposerQuotes,
  ComposerRejected,
  ComposerRoot,
  ComposerSend,
  ComposerStop,
  ComposerSuggest,
  ComposerToggles,
  ComposerTokenCount,
  DEFAULT_ACCEPT,
  composeParts,
  composerKeyAction,
  mergeAttachments,
  readFileAsAttachment,
  screenFiles,
  useComposer,
  type ComposerAttachment,
  type ComposerState,
  type UseComposerOptions,
} from "./composer.js";
import type { QuoteBus } from "./quotes.js";
import type { ClipBus } from "./clips.js";
import { enLabels, formatBytes } from "./labels.js";

// No DOM in this suite (vitest runs in node): the hook is rendered once on the server, its state is
// captured, and its handlers are called with event-shaped objects. A server render ignores state
// updates made after it, so what is checked is what a handler DOES (send, stop, clear, prevent),
// and the pure rules it delegates to are checked on their own.

type Recorded = { log: string[]; sent: { parts: unknown; opts: unknown }[]; stops: number };

function makeClient(runner: ConstructorParameters<typeof AgentClient>[0]["runner"] = async function* () {}) {
  const client = new AgentClient(serverRunConfig({ runner: runner! }));
  const rec: Recorded = { log: [], sent: [], stops: 0 };
  const realSend = client.send.bind(client);
  return {
    client,
    rec,
    /** Record sends instead of running them, so tests read exactly what the composer asked for. */
    intercept() {
      client.send = (async (parts: unknown, opts: unknown) => {
        rec.log.push("send");
        rec.sent.push({ parts, opts });
      }) as typeof client.send;
      client.stop = () => {
        rec.log.push("stop");
        rec.stops += 1;
      };
      return this;
    },
    realSend,
  };
}

const wrap = (client: AgentClient, node: ReactNode) => <AgentProvider client={client}>{node}</AgentProvider>;

/** Render the hook alone and hand back what it returned. */
function capture(client: AgentClient, options: UseComposerOptions = {}): ComposerState {
  let state: ComposerState | undefined;
  function Probe() {
    state = useComposer(options);
    return null;
  }
  renderToStaticMarkup(wrap(client, <Probe />));
  return state!;
}

const key = (k: string, extra: Partial<{ shiftKey: boolean; keyCode: number; isComposing: boolean }> = {}) => {
  const event = {
    key: k,
    shiftKey: extra.shiftKey ?? false,
    keyCode: extra.keyCode ?? 0,
    nativeEvent: { isComposing: extra.isComposing ?? false },
    defaultPrevented: false,
    preventDefault() {
      event.defaultPrevented = true;
    },
  };
  return event;
};

const quote = (over: Partial<DocumentQuoteRef> = {}): DocumentQuoteRef => ({
  docId: "d1",
  title: "Lease",
  revision: 1,
  blocks: [0, 0],
  start: 0,
  end: 10,
  text: "  The tenant\n  shall pay  ",
  ...over,
});

function fakeQuoteBus(quotes: DocumentQuoteRef[], log: string[]): QuoteBus & { removed: number[] } {
  const removed: number[] = [];
  return {
    quotes,
    removed,
    add() {},
    remove(i) {
      removed.push(i);
    },
    clear() {
      log.push("clear-quotes");
    },
  };
}

const clip: ContextClip = { kind: "excerpt", id: "c1", text: "an excerpt" };
function fakeClipBus(clips: ContextClip[], log: string[]): ClipBus {
  return {
    clips,
    add() {},
    remove() {},
    provide() {},
    take() {
      log.push("take-clips");
      return clips;
    },
  };
}

const file = (name: string, type: string, size: number, lastModified = 1) => ({ name, type, size, lastModified }) as unknown as File;

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------------------------

describe("useComposer, used alone", () => {
  it("has nothing to send when empty, and submit does nothing", () => {
    const { client, rec } = makeClient().intercept();
    const s = capture(client);
    expect(s.value).toBe("");
    expect(s.hasContent).toBe(false);
    expect(s.canSend).toBe(false);
    s.submit();
    expect(rec.sent).toEqual([]);
  });

  it("sends the trimmed text and clears it", () => {
    const { client, rec } = makeClient().intercept();
    const changes: string[] = [];
    const s = capture(client, { value: "  hello  ", onValueChange: (v) => changes.push(v) });
    expect(s.canSend).toBe(true);
    s.submit();
    expect(rec.sent).toEqual([{ parts: [{ type: "text", text: "hello" }], opts: undefined }]);
    expect(changes).toEqual([""]);
  });

  it("treats whitespace as nothing to send", () => {
    const { client, rec } = makeClient().intercept();
    const s = capture(client, { value: "   \n " });
    expect(s.canSend).toBe(false);
    s.submit();
    expect(rec.sent).toEqual([]);
  });

  it("refuses to send past maxInputTokens", () => {
    const { client, rec } = makeClient().intercept();
    const s = capture(client, { value: "a fairly long sentence that is surely more than one token", maxInputTokens: 1 });
    expect(s.tokens).toBeGreaterThan(1);
    expect(s.overLimit).toBe(true);
    expect(s.hasContent).toBe(true);
    expect(s.canSend).toBe(false);
    s.submit();
    expect(rec.sent).toEqual([]);
  });

  it("does not send while a run is in flight, and disables the file picker", async () => {
    const { client, rec } = makeClient(async function* () {
      await new Promise(() => {});
    });
    void client.send("first");
    await Promise.resolve();
    expect(client.isRunning).toBe(true);
    const sends: unknown[] = [];
    client.send = (async (p: unknown) => void sends.push(p)) as typeof client.send;
    const s = capture(client, { value: "second" });
    expect(s.running).toBe(true);
    expect(s.canSend).toBe(false);
    expect(s.fileInputProps.disabled).toBe(true);
    s.submit();
    expect(sends).toEqual([]);
    expect(rec.sent).toEqual([]);
  });

  it("uses the accept list it is given, images, PDF and text by default", () => {
    const { client } = makeClient();
    expect(capture(client).accept).toBe(DEFAULT_ACCEPT);
    expect(capture(client).fileInputProps).toMatchObject({ type: "file", multiple: true, accept: DEFAULT_ACCEPT, disabled: false });
    expect(capture(client, { accept: ".csv" }).fileInputProps.accept).toBe(".csv");
  });
});

describe("useComposer, spread on a host's own elements", () => {
  it("fits a plain form with a one-line input, as the guide shows", () => {
    const { client } = makeClient();
    function HostComposer() {
      const c = useComposer({ accept: "image/*" });
      return (
        <form {...c.rootProps}>
          <input {...c.inputProps} />
          <input {...c.fileInputProps} hidden />
          <button disabled={!c.canSend}>Send</button>
        </form>
      );
    }
    expect(renderToStaticMarkup(wrap(client, <HostComposer />))).toBe(
      '<form><input value=""/><input type="file" multiple="" accept="image/*" hidden=""/><button disabled="">Send</button></form>',
    );
  });
});

describe("useComposer: the keyboard", () => {
  it("sends on Enter and prevents the newline", () => {
    const { client, rec } = makeClient().intercept();
    const s = capture(client, { value: "hi" });
    const e = key("Enter");
    s.inputProps.onKeyDown(e as never);
    expect(e.defaultPrevented).toBe(true);
    expect(rec.sent).toHaveLength(1);
  });

  it("breaks the line on Shift+Enter", () => {
    const { client, rec } = makeClient().intercept();
    const s = capture(client, { value: "hi" });
    const e = key("Enter", { shiftKey: true });
    s.inputProps.onKeyDown(e as never);
    expect(e.defaultPrevented).toBe(false);
    expect(rec.sent).toEqual([]);
  });

  it("does not send on the Enter that confirms an IME candidate (isComposing, or Safari's keyCode 229)", () => {
    const { client, rec } = makeClient().intercept();
    const s = capture(client, { value: "注音" });
    for (const e of [key("Enter", { isComposing: true }), key("Enter", { keyCode: 229 })]) {
      s.inputProps.onKeyDown(e as never);
      expect(e.defaultPrevented).toBe(false);
    }
    expect(rec.sent).toEqual([]);
  });

  it("stops the run on Esc, but not on the Esc that closes an IME window", async () => {
    const { client } = makeClient(async function* () {
      await new Promise(() => {});
    });
    void client.send("first");
    await Promise.resolve();
    let stops = 0;
    client.stop = () => void (stops += 1);
    const s = capture(client);
    s.inputProps.onKeyDown(key("Escape", { isComposing: true }) as never);
    s.inputProps.onKeyDown(key("Escape", { keyCode: 229 }) as never);
    expect(stops).toBe(0);
    const e = key("Escape");
    s.inputProps.onKeyDown(e as never);
    expect(stops).toBe(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it("does nothing on Esc when no run is in flight", () => {
    const { client, rec } = makeClient().intercept();
    const s = capture(client);
    const e = key("Escape");
    s.inputProps.onKeyDown(e as never);
    expect(rec.stops).toBe(0);
    expect(e.defaultPrevented).toBe(false);
  });

  it("recalls the last thing sent on ArrowUp in an empty box, and only then", async () => {
    const { client } = makeClient();
    await client.send("what about clause 3?");
    const changes: string[] = [];
    const empty = capture(client, { value: "", onValueChange: (v) => changes.push(v) });
    const e = key("ArrowUp");
    empty.inputProps.onKeyDown(e as never);
    expect(e.defaultPrevented).toBe(true);
    expect(changes).toEqual(["what about clause 3?"]);

    const typed = capture(client, { value: "draft", onValueChange: (v) => changes.push(v) });
    const e2 = key("ArrowUp");
    typed.inputProps.onKeyDown(e2 as never);
    expect(e2.defaultPrevented).toBe(false);
    expect(changes).toHaveLength(1);
  });

  it("leaves ArrowUp alone when there is nothing to recall", () => {
    const { client } = makeClient();
    const s = capture(client);
    const e = key("ArrowUp");
    s.inputProps.onKeyDown(e as never);
    expect(e.defaultPrevented).toBe(false);
  });
});

describe("composerKeyAction", () => {
  const closed = { menuOpen: false, menuLength: 0, activeIndex: 0, running: false, empty: false };
  const open = { menuOpen: true, menuLength: 3, activeIndex: 0, running: true, empty: true };

  it("gives the open menu the arrows, wrapping both ways", () => {
    expect(composerKeyAction({ key: "ArrowDown" }, open)).toEqual({ type: "menu-move", index: 1 });
    expect(composerKeyAction({ key: "ArrowDown" }, { ...open, activeIndex: 2 })).toEqual({ type: "menu-move", index: 0 });
    expect(composerKeyAction({ key: "ArrowUp" }, open)).toEqual({ type: "menu-move", index: 2 });
  });

  it("makes Enter and Tab complete the highlighted item instead of sending, Shift or not", () => {
    expect(composerKeyAction({ key: "Enter" }, { ...open, activeIndex: 1 })).toEqual({ type: "menu-pick", index: 1 });
    expect(composerKeyAction({ key: "Tab" }, open)).toEqual({ type: "menu-pick", index: 0 });
    expect(composerKeyAction({ key: "Enter", shiftKey: true }, open)).toEqual({ type: "menu-pick", index: 0 });
  });

  it("makes Esc close the menu rather than stop the run", () => {
    expect(composerKeyAction({ key: "Escape" }, open)).toEqual({ type: "menu-close" });
  });

  it("lets keys pass the menu while an IME is composing", () => {
    expect(composerKeyAction({ key: "ArrowDown", isComposing: true }, open)).toBeNull();
    expect(composerKeyAction({ key: "Enter", isComposing: true }, open)).toBeNull();
  });

  it("sends on Enter, never with Shift or during composition", () => {
    expect(composerKeyAction({ key: "Enter" }, closed)).toEqual({ type: "submit" });
    expect(composerKeyAction({ key: "Enter", shiftKey: true }, closed)).toBeNull();
    expect(composerKeyAction({ key: "Enter", isComposing: true }, closed)).toBeNull();
    expect(composerKeyAction({ key: "Enter", keyCode: 229 }, closed)).toBeNull();
  });

  it("stops on Esc only while running and not composing", () => {
    expect(composerKeyAction({ key: "Escape" }, { ...closed, running: true })).toEqual({ type: "stop" });
    expect(composerKeyAction({ key: "Escape" }, closed)).toBeNull();
    expect(composerKeyAction({ key: "Escape", keyCode: 229 }, { ...closed, running: true })).toBeNull();
  });

  it("recalls on ArrowUp only in an empty box", () => {
    expect(composerKeyAction({ key: "ArrowUp" }, { ...closed, empty: true })).toEqual({ type: "recall" });
    expect(composerKeyAction({ key: "ArrowUp" }, closed)).toBeNull();
    expect(composerKeyAction({ key: "ArrowUp", isComposing: true }, { ...closed, empty: true })).toBeNull();
  });
});

describe("useComposer: what a send takes with it", () => {
  it("clears the quotes before the run starts, and sends them with this message", () => {
    const { client, rec } = makeClient().intercept();
    const q = quote();
    const bus = fakeQuoteBus([q], rec.log);
    const s = capture(client, { value: "is this fair?", quoteBus: bus });
    s.submit();
    expect(rec.log).toEqual(["clear-quotes", "send"]);
    expect(rec.sent[0]!.opts).toEqual({ quotes: [q] });
  });

  it("sends a quote alone", () => {
    const { client, rec } = makeClient().intercept();
    const s = capture(client, { quoteBus: fakeQuoteBus([quote()], rec.log) });
    expect(s.canSend).toBe(true);
    s.submit();
    expect(rec.sent[0]!.parts).toEqual([]);
  });

  it("takes the clips before the run starts and sends them with this message", () => {
    const { client, rec } = makeClient().intercept();
    const s = capture(client, { clipBus: fakeClipBus([clip], rec.log) });
    expect(s.hasContent).toBe(true);
    s.submit();
    expect(rec.log).toEqual(["take-clips", "send"]);
    expect(rec.sent[0]!.opts).toEqual({ clips: [clip] });
  });

  it("removes a quote by index through the bus", () => {
    const { client, rec } = makeClient().intercept();
    const bus = fakeQuoteBus([quote(), quote({ start: 20, end: 30 })], rec.log);
    capture(client, { quoteBus: bus }).removeQuote(1);
    expect(bus.removed).toEqual([1]);
  });

  it("collapses an auto-grown textarea back to its base height after a send", () => {
    const { client } = makeClient().intercept();
    const s = capture(client, { value: "hi" });
    const el = { style: { height: "160px" } };
    s.inputProps.ref(el as never);
    s.submit();
    expect(el.style.height).toBe("");
  });

  it("grows a textarea with its text, clamped at 180px, and leaves an <input> its height", () => {
    const { client } = makeClient();
    const s = capture(client);
    const field = (tagName: string, scrollHeight: number) => ({ tagName, value: "x", selectionStart: 1, scrollHeight, style: { height: "40px" } });
    const tall = field("TEXTAREA", 500);
    s.inputProps.onChange({ target: tall } as never);
    expect(tall.style.height).toBe("180px");
    const short = field("TEXTAREA", 64);
    s.inputProps.onChange({ target: short } as never);
    expect(short.style.height).toBe("64px");
    const input = field("INPUT", 500);
    s.inputProps.onChange({ target: input } as never);
    expect(input.style.height).toBe("40px");
  });
});

describe("useComposer: attachments", () => {
  const pdf: ContentPart = { type: "file", source: { kind: "base64", data: "AAA" }, mediaType: "application/pdf", filename: "lease.pdf" };

  it("reads host-staged files back from the client, without a byte count, and never inlines them", () => {
    const { client, rec } = makeClient().intercept();
    client.attach(pdf);
    const s = capture(client, { value: "summarise", onAttachFile: () => {} });
    expect(s.hostStaged).toBe(true);
    expect(s.attachments).toEqual([{ id: "staged:0", name: "lease.pdf", size: 0, part: pdf }]);
    s.submit();
    // The client appends staged parts itself; inlining them too would send the file twice.
    expect(rec.sent[0]!.parts).toEqual([{ type: "text", text: "summarise" }]);
  });

  it("does not show the client's staged parts when the composer holds files itself", () => {
    const { client } = makeClient();
    client.attach(pdf);
    const s = capture(client);
    expect(s.hostStaged).toBe(false);
    expect(s.attachments).toEqual([]);
  });

  it("sends host-staged files alone", () => {
    const { client } = makeClient();
    client.attach(pdf);
    expect(capture(client, { onAttachFile: () => {} }).canSend).toBe(true);
  });

  it("removes a host-staged file from the client", () => {
    const { client } = makeClient();
    client.attach(pdf);
    client.attach({ ...pdf, filename: "b.pdf" } as ContentPart);
    capture(client, { onAttachFile: () => {} }).removeAttachment(0);
    expect((client.store.get().attachments as { filename?: string }[]).map((p) => p.filename)).toEqual(["b.pdf"]);
  });

  it("hands only accepted files to the host, and survives a host that throws", async () => {
    const { client } = makeClient();
    const seen: string[] = [];
    const s = capture(client, {
      accept: "application/pdf",
      maxFileBytes: 100,
      onAttachFile: (f) => {
        seen.push(f.name);
        if (f.name === "bad.pdf") throw new Error("upload failed");
      },
    });
    await expect(
      s.addFiles([file("a.pdf", "application/pdf", 10), file("big.pdf", "application/pdf", 1000), file("x.zip", "application/zip", 1), file("bad.pdf", "application/pdf", 1)]),
    ).resolves.toBeUndefined();
    expect(seen).toEqual(["a.pdf", "bad.pdf"]);
  });
});

describe("file rules", () => {
  it("screens by type and size, saying why", () => {
    const { accepted, refusals } = screenFiles(
      [file("a.png", "image/png", 10), file("b.zip", "application/zip", 10), file("c.png", "image/png", 5000)],
      "image/*",
      1024,
      enLabels,
    );
    expect(accepted.map((f) => f.name)).toEqual(["a.png"]);
    expect(refusals).toEqual([enLabels.fileNotAccepted("b.zip"), enLabels.fileTooLarge("c.png", formatBytes(1024))]);
  });

  it("has no size limit unless given one", () => {
    expect(screenFiles([file("a.png", "image/png", 1e9)], "image/*", undefined, enLabels).accepted).toHaveLength(1);
  });

  it("dedupes a file attached twice", () => {
    const a: ComposerAttachment = { id: "a:1:1", name: "a", size: 1, part: { type: "text", text: "" } };
    const b: ComposerAttachment = { id: "b:1:1", name: "b", size: 1, part: { type: "text", text: "" } };
    expect(mergeAttachments([a], [a, b]).map((x) => x.id)).toEqual(["a:1:1", "b:1:1"]);
  });

  it("puts local files before the text, and leaves host-staged ones to the client", () => {
    const a: ComposerAttachment = { id: "a", name: "a", size: 1, part: { type: "image", source: { kind: "base64", data: "x" }, mediaType: "image/png" } };
    expect(composeParts("hi", [a], false)).toEqual([a.part, { type: "text", text: "hi" }]);
    expect(composeParts("hi", [a], true)).toEqual([{ type: "text", text: "hi" }]);
    expect(composeParts("", [a], false)).toEqual([a.part]);
  });

  it("reads an image as an image part and anything else as a file part, keyed by identity", async () => {
    class FakeReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL(f: File) {
        if (f.name === "broken") return queueMicrotask(() => this.onerror?.());
        this.result = `data:${f.type};base64,QUJD`;
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("FileReader", FakeReader);
    await expect(readFileAsAttachment(file("p.png", "image/png", 3, 7))).resolves.toEqual({
      id: "p.png:3:7",
      name: "p.png",
      size: 3,
      part: { type: "image", source: { kind: "base64", data: "QUJD" }, mediaType: "image/png" },
    });
    await expect(readFileAsAttachment(file("n.txt", "text/plain", 3, 7))).resolves.toMatchObject({
      part: { type: "file", mediaType: "text/plain", filename: "n.txt" },
    });
    await expect(readFileAsAttachment(file("broken", "text/plain", 1))).rejects.toThrow("broken");
  });
});

// ---------------------------------------------------------------------------------------------

/** Render one primitive under a Root that is given a composer, so each state can be set directly. */
function underRoot(client: AgentClient, overrides: Partial<ComposerState>, node: ReactNode): string {
  const base = capture(client);
  return renderToStaticMarkup(wrap(client, <ComposerRoot composer={{ ...base, ...overrides }}>{node}</ComposerRoot>));
}
const inner = (html: string) => html.replace(/^<form class="sc-composer">/, "").replace(/<\/form>$/, "");

describe("primitives, each alone under ComposerRoot", () => {
  const { client } = makeClient();

  it("Root is a form with the composer class, and adds the host's", () => {
    expect(renderToStaticMarkup(wrap(client, <ComposerRoot />))).toBe('<form class="sc-composer"></form>');
    expect(renderToStaticMarkup(wrap(client, <ComposerRoot className="mine" />))).toBe('<form class="sc-composer mine"></form>');
  });

  it("Input is the labelled textarea", () => {
    const html = inner(underRoot(client, { value: "hello" }, <ComposerInput />));
    expect(html).toBe('<textarea class="sc-composer__input" rows="1" placeholder="Ask anything…" aria-label="Ask anything…">hello</textarea>');
    expect(inner(underRoot(client, {}, <ComposerInput placeholder="Ask Milo" />))).toContain('aria-label="Ask Milo"');
  });

  it("Suggest draws nothing until a trigger is open with matches", () => {
    expect(inner(underRoot(client, {}, <ComposerSuggest />))).toBe("");
    const items = [{ id: "legal", label: "Legal", hint: "contracts" }, { id: "lead", label: "Lead" }];
    expect(inner(underRoot(client, { trigger: { trigger: "/", query: "le", start: 0 }, suggestions: [] }, <ComposerSuggest />))).toBe("");
    const html = inner(underRoot(client, { trigger: { trigger: "/", query: "le", start: 0 }, suggestions: items, activeIndex: 1 }, <ComposerSuggest />));
    expect(html).toContain('class="sc-suggest"');
    expect(html.match(/aria-selected="true"[^>]*>(?:<[^>]+>)*([^<]+)/)?.[1]).toBe("Lead");
  });

  it("Clips draws nothing without clips, the chips with them", () => {
    expect(inner(underRoot(client, { clipBus: null }, <ComposerClips />))).toBe("");
    expect(inner(underRoot(client, { clipBus: fakeClipBus([clip], []) }, <ComposerClips />))).toContain('class="sc-clip sc-clip--excerpt"');
  });

  it("Quotes draws nothing without quotes, and each quote on one line with a remove button", () => {
    expect(inner(underRoot(client, {}, <ComposerQuotes />))).toBe("");
    const html = inner(underRoot(client, { quotes: [quote()] }, <ComposerQuotes />));
    expect(html).toContain('<ul class="sc-quotes" aria-label="');
    expect(html).toContain('<span class="sc-quote__text">The tenant shall pay</span>');
    expect(html).toContain(`aria-label="${enLabels.removeQuote("Lease")}"`);
  });

  it("Rejected draws nothing without refusals, and says them as an alert", () => {
    expect(inner(underRoot(client, {}, <ComposerRejected />))).toBe("");
    expect(inner(underRoot(client, { rejected: ["x.zip is not a type that can be attached."] }, <ComposerRejected />))).toBe(
      '<ul class="sc-composer__rejected" role="alert"><li>x.zip is not a type that can be attached.</li></ul>',
    );
  });

  it("Attachments draws nothing without files, a size for local files and none for host-staged ones", () => {
    expect(inner(underRoot(client, {}, <ComposerAttachments />))).toBe("");
    const part: ContentPart = { type: "text", text: "" };
    const html = inner(
      underRoot(client, { attachments: [{ id: "a", name: "a.png", size: 2048, part }, { id: "staged:0", name: "b.pdf", size: 0, part }] }, <ComposerAttachments />),
    );
    expect(html.match(/sc-attachment__size/g)).toHaveLength(1);
    expect(html).toContain(`>${formatBytes(2048)}<`);
    expect(html).toContain(`aria-label="${enLabels.removeAttachment("b.pdf")}"`);
  });

  it("AttachButton is the file picker, disabled during a run", () => {
    const idle = inner(underRoot(client, {}, <ComposerAttachButton />));
    expect(idle).toContain(`<input type="file" multiple="" accept="${DEFAULT_ACCEPT}" class="sc-composer__file"/>`);
    expect(idle).toContain('aria-disabled="false"');
    const busy = capture(client);
    const running = inner(underRoot(client, { running: true, fileInputProps: { ...busy.fileInputProps, disabled: true } }, <ComposerAttachButton />));
    expect(running).toContain('aria-disabled="true"');
    expect(running).toContain('disabled=""');
  });

  it("TokenCount stays out of the way below 400 tokens and turns negative past the limit", () => {
    expect(inner(underRoot(client, { tokens: 400 }, <ComposerTokenCount />))).toBe("");
    expect(inner(underRoot(client, { tokens: 1200 }, <ComposerTokenCount />))).toBe('<span class="sc-composer__tokens">1,200 tok</span>');
    expect(inner(underRoot(client, { tokens: 1200, overLimit: true }, <ComposerTokenCount />))).toBe(
      '<span class="sc-composer__tokens sc-tone--negative">1,200 tok</span>',
    );
  });

  it("Send is a submit button, disabled with nothing to send or over the limit, absent during a run", () => {
    expect(inner(underRoot(client, { hasContent: false }, <ComposerSend />))).toBe('<button type="submit" class="sc-btn sc-btn--primary" disabled="">Send</button>');
    expect(inner(underRoot(client, { hasContent: true }, <ComposerSend />))).toBe('<button type="submit" class="sc-btn sc-btn--primary">Send</button>');
    expect(inner(underRoot(client, { hasContent: true, overLimit: true }, <ComposerSend />))).toContain('disabled=""');
    expect(inner(underRoot(client, { running: true }, <ComposerSend />))).toBe("");
  });

  it("Stop is absent when idle, live during a run, and disabled once pressed", () => {
    expect(inner(underRoot(client, {}, <ComposerStop />))).toBe("");
    expect(inner(underRoot(client, { running: true }, <ComposerStop />))).toBe('<button type="button" class="sc-btn sc-btn--ghost">Stop</button>');
    expect(inner(underRoot(client, { running: true, stopping: true }, <ComposerStop />))).toBe(
      '<button type="button" class="sc-btn sc-btn--ghost" disabled="">Stopping…</button>',
    );
  });

  it("ModelPicker and Toggles draw nothing without a list", () => {
    expect(inner(underRoot(client, {}, <ComposerModelPicker />))).toBe("");
    expect(inner(underRoot(client, {}, <ComposerToggles />))).toBe("");
    expect(inner(underRoot(client, {}, <ComposerModelPicker models={["a", "b"]} model="b" />))).toContain('<option value="b" selected="">b</option>');
    expect(inner(underRoot(client, {}, <ComposerToggles toggles={[{ id: "w", label: "Web", on: true, onChange() {} }]} />))).toBe(
      '<button type="button" class="sc-toggle sc-toggle--on" aria-pressed="true">Web</button>',
    );
  });

  it("refuse to render outside a Root", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => renderToStaticMarkup(wrap(client, <ComposerInput />))).toThrow(/ComposerRoot/);
  });

  it("are reachable as Composer.Root, Composer.Input, …", () => {
    expect(Composer.Root).toBe(ComposerRoot);
    expect(Composer.Input).toBe(ComposerInput);
    expect(Composer.Send).toBe(ComposerSend);
    expect(Composer.Stop).toBe(ComposerStop);
  });
});

describe("Root + Input alone", () => {
  // Calls the primitives as functions inside a component, so their hooks run there and the
  // elements they return (with their handlers) can be inspected and fired.
  function grab(client: AgentClient, options: UseComposerOptions) {
    let form: ReactElement<{ onSubmit: (e: unknown) => void }> | undefined;
    let input: ReactElement<{ onKeyDown: (e: unknown) => void }> | undefined;
    function InputGrab() {
      input = ComposerInput({}) as typeof input;
      return input!;
    }
    function RootGrab() {
      const provider = ComposerRoot({ ...options, children: <InputGrab /> }) as ReactElement<{ children: typeof form }>;
      form = provider.props.children;
      return provider;
    }
    const html = renderToStaticMarkup(wrap(client, <RootGrab />));
    return { html, form: form!, input: input! };
  }

  it("draw a form with a textarea and no buttons", () => {
    const { client } = makeClient();
    const { html } = grab(client, {});
    expect(html).toBe('<form class="sc-composer"><textarea class="sc-composer__input" rows="1" placeholder="Ask anything…" aria-label="Ask anything…"></textarea></form>');
  });

  it("send on Enter in the input", () => {
    const { client, rec } = makeClient().intercept();
    const { input } = grab(client, { value: "from the keyboard" });
    input.props.onKeyDown(key("Enter"));
    expect(rec.sent).toEqual([{ parts: [{ type: "text", text: "from the keyboard" }], opts: undefined }]);
  });

  it("send when the form is submitted", () => {
    const { client, rec } = makeClient().intercept();
    const { form } = grab(client, { value: "from the form" });
    let prevented = false;
    form.props.onSubmit({ preventDefault: () => (prevented = true) });
    expect(prevented).toBe(true);
    expect(rec.sent).toEqual([{ parts: [{ type: "text", text: "from the form" }], opts: undefined }]);
  });
});

describe("Composer, the default arrangement", () => {
  const { client } = makeClient();

  it("is a single row without accessories", () => {
    const html = renderToStaticMarkup(wrap(client, <Composer />));
    expect(html).toMatch(/^<form class="sc-composer"><textarea class="sc-composer__input"[^>]*><\/textarea><label class="sc-btn sc-btn--ghost sc-btn--sm"/);
    expect(html).toMatch(/<button type="submit" class="sc-btn sc-btn--primary" disabled="">Send<\/button><\/form>$/);
  });

  it("stacks the controls on a bar with a model list or toggles", () => {
    const html = renderToStaticMarkup(wrap(client, <Composer models={["m1"]} toolToggles={[{ id: "w", label: "Web", on: false, onChange() {} }]} />));
    expect(html).toContain('<form class="sc-composer sc-composer--stacked">');
    expect(html).toMatch(/<div class="sc-composer__bar"><select class="sc-composer__model"[^>]*>.*<\/select><button type="button" class="sc-toggle" aria-pressed="false">Web<\/button><span class="sc-composer__spacer"><\/span><label/);
  });
});
