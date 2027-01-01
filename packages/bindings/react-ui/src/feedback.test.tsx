import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Message } from "@supersolutions/super-harness-core";
import { AgentClient, serverRunConfig } from "@supersolutions/super-chat-client";
import { AgentProvider } from "@supersolutions/super-chat-react";
import { FeedbackForm, feedbackFormLabelsEn, feedbackFormLabelsZhTW } from "./feedback.js";
import { MessageView } from "./Thread.js";

const reasons = [
  { key: "wrong", label: "Wrong answer" },
  { key: "long", label: "Too long" },
];
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("FeedbackForm", () => {
  it("lists the host's reasons and a note, and asks for consent only when told to", () => {
    const html = renderToStaticMarkup(<FeedbackForm reasons={reasons} onSubmit={() => {}} onCancel={() => {}} />);
    expect(text(html)).toBe("What was wrong? (pick any) Wrong answer Too long Anything to add? (optional) Send Cancel");
    expect(html).not.toContain("sc-feedback-form__share");
    expect(html).not.toContain("Take back");
  });

  it("the consent starts unchecked even when the host asks for it", () => {
    const html = renderToStaticMarkup(<FeedbackForm reasons={reasons} share={{ label: "May the team read this?", hint: "If not, only the verdict is counted." }} onSubmit={() => {}} onCancel={() => {}} />);
    expect(html).toContain("May the team read this?");
    expect(html).toContain("If not, only the verdict is counted.");
    const box = html.match(/<input[^>]*type="checkbox"[^>]*>(?=<span>May)/)?.[0] ?? "";
    expect(box).not.toContain("checked");
  });

  it("starts from an earlier verdict and offers to take it back", () => {
    const html = renderToStaticMarkup(
      <FeedbackForm reasons={reasons} initial={{ reasons: ["long"], note: "rambling", share: false }} onSubmit={() => {}} onCancel={() => {}} onTakeBack={() => {}} />,
    );
    expect(html).toMatch(/checked=""[^>]*\/><span>Too long/);
    expect(html).toContain("rambling");
    expect(html).toContain("Take back");
  });

  it("can leave out the note and speak another language", () => {
    const html = renderToStaticMarkup(<FeedbackForm reasons={reasons} note={false} labels={feedbackFormLabelsZhTW} onSubmit={() => {}} onCancel={() => {}} />);
    expect(html).not.toContain("<textarea");
    expect(text(html)).toContain(feedbackFormLabelsZhTW.reasons);
    expect(feedbackFormLabelsZhTW.send).not.toBe(feedbackFormLabelsEn.send);
  });
});

describe("thumbs on an answer", () => {
  const answer: Message = { id: "a1", role: "assistant", parts: [{ type: "text", text: "Here is the answer." }] };
  const client = new AgentClient(serverRunConfig({ runner: async function* () {} }));
  const render = (props: Parameters<typeof MessageView>[0]) =>
    renderToStaticMarkup(
      <AgentProvider client={client}>
        <MessageView {...props} />
      </AgentProvider>,
    );

  it("draw the form closed: it opens only when the bad thumb is pressed", () => {
    const html = render({ message: answer, onFeedback: () => {}, feedbackForm: { reasons } });
    expect(html).toContain("sc-feedback");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("sc-feedback-form");
  });

  it("have no expanded state without a form, as before", () => {
    const html = render({ message: answer, onFeedback: () => {} });
    expect(html).not.toContain("aria-expanded");
  });
});
