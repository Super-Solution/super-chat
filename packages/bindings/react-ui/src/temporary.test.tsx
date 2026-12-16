import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentClient, serverRunConfig } from "@supersolutions/super-chat-client";
import { AgentProvider, useTemporaryChat } from "@supersolutions/super-chat-react";
import { TemporaryChatNotice, TemporaryChatToggle } from "./temporary.js";
import { Composer, Thread } from "./Thread.js";
import { LabelsProvider, zhTW } from "./labels.js";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const client = (over: Parameters<typeof serverRunConfig>[0] extends infer O ? Partial<O> : never = {}) =>
  new AgentClient(serverRunConfig({ runner: async function* () {}, ...over }));
const wrap = (c: AgentClient, node: ReactNode) => <AgentProvider client={c}>{node}</AgentProvider>;

describe("temporary chat UI", () => {
  it("draws the switch pressed or not, and no note in a regular chat", () => {
    const c = client();
    expect(renderToStaticMarkup(wrap(c, <TemporaryChatToggle />))).toContain('aria-pressed="false"');
    expect(renderToStaticMarkup(wrap(c, <TemporaryChatNotice />))).toBe("");
    c.setTemporary(true);
    const html = renderToStaticMarkup(wrap(c, <TemporaryChatToggle />));
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("sc-toggle--on");
    expect(text(html)).toBe("Temporary chat");
  });

  it("says what the mode means, and whether the chat is kept", () => {
    const unsaved = client({ temporary: true });
    expect(text(renderToStaticMarkup(wrap(unsaved, <TemporaryChatNotice />)))).toContain("won’t be saved");
    const saved = client({ temporary: true, temporaryChat: { persist: true } });
    expect(text(renderToStaticMarkup(wrap(saved, <TemporaryChatNotice />)))).not.toContain("saved");
  });

  it("reads in zh-TW", () => {
    const c = client({ temporary: true });
    const html = renderToStaticMarkup(
      <LabelsProvider labels={zhTW}>
        {wrap(c, <><TemporaryChatToggle /><TemporaryChatNotice /></>)}
      </LabelsProvider>,
    );
    expect(text(html)).toContain("臨時對話");
    expect(text(html)).toContain("不會參考或更新記憶，也不會存進對話紀錄");
  });

  it("the Thread shows the note, and the Composer shows the switch when asked", () => {
    const c = client({ temporary: true });
    expect(renderToStaticMarkup(wrap(c, <Thread />))).toContain("sc-temporary-note");
    expect(renderToStaticMarkup(wrap(c, <Composer />))).not.toContain("sc-temporary-toggle");
    const html = renderToStaticMarkup(wrap(c, <Composer temporaryChat />));
    expect(html).toContain("sc-temporary-toggle");
    expect(html).toContain("sc-composer--stacked");
  });

  it("the hook flips the client's mode", () => {
    const c = client();
    let state: ReturnType<typeof useTemporaryChat> | undefined;
    const Probe = () => {
      state = useTemporaryChat();
      return null;
    };
    renderToStaticMarkup(wrap(c, <Probe />));
    expect(state?.temporary).toBe(false);
    state!.setTemporary(true);
    expect(c.temporary).toBe(true);
  });
});
