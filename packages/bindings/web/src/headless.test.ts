// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { ContextBuilder, ToolRegistry, createMemoryThreadStore, createOpenAIProvider, type Transport } from "@supersolutions/super-harness-core";
import { AgentClient } from "@supersolutions/super-chat-client";
import { attachmentsState, branchState, composerState, temporaryChatState, threadListState, threadState } from "./headless.js";

/** A model that answers every turn with the same words, in the OpenAI Responses stream. */
function answering(text: string): Transport {
  return {
    kind: "custom",
    credentialSafe: true,
    async fetch() {
      const response = { id: "r1", object: "response", created_at: 0, model: "test", status: "completed", usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };
      const events = [
        { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
        { type: "response.output_text.delta", delta: text },
        { type: "response.completed", response: { ...response, output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }] } },
      ];
      const body = events.map((e, i) => `event: ${e.type}\ndata: ${JSON.stringify({ ...e, sequence_number: i + 1 })}\n\n`).join("");
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  };
}

const client = (text = "Hello **there**") =>
  new AgentClient({
    provider: createOpenAIProvider({ transport: answering(text), dialect: "responses" }),
    model: "test",
    tools: new ToolRegistry(),
    toolResolution: { presets: [] },
    contextBuilder: new ContextBuilder({ identity: "test" }),
    threadStore: createMemoryThreadStore(),
  });

const key = (name: string) => ({ key: name, shiftKey: false, keyCode: 0, isComposing: false, preventDefault: () => {} });

describe("thread state for a screen of your own", () => {
  it("answers the same object until something changed, and tells each change", async () => {
    const agent = client();
    const thread = threadState(agent);
    const before = thread.get();
    expect(thread.get()).toBe(before);
    const seen = vi.fn();
    const stop = thread.subscribe(seen);
    await thread.get().send("Hi");
    expect(seen).toHaveBeenCalled();
    expect(thread.get().messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(thread.get().isRunning).toBe(false);
    stop();
    seen.mockClear();
    thread.get().clear();
    expect(seen).not.toHaveBeenCalled();
    expect(thread.get().messages).toEqual([]);
  });

  it("counts the versions of an edited message and moves between them", async () => {
    const agent = client();
    await agent.send("One");
    await agent.editMessage(agent.store.get().messages[0]!.id, "Two");
    const id = agent.store.get().messages[0]!.id;
    const branch = branchState(agent, id);
    expect(branch.get()).toMatchObject({ index: 1, count: 2 });
    branch.get().prev();
    expect(agent.store.get().messages[0]!.parts).toEqual([{ type: "text", text: "One" }]);
  });

  it("lists saved conversations, renames and removes one", async () => {
    const agent = client();
    await agent.send("First");
    const list = threadListState(agent);
    const stop = list.subscribe(() => {});
    await vi.waitFor(() => expect(list.get().threads).toHaveLength(1));
    const [first] = list.get().threads;
    await list.get().rename(first!.id, "Renamed");
    expect(list.get().threads[0]!.title).toBe("Renamed");
    await list.get().remove(first!.id);
    expect(list.get().threads).toHaveLength(0);
    expect(agent.store.get().messages).toEqual([]);
    stop();
  });

  it("stages a part and switches to a temporary chat", () => {
    const agent = client();
    const attachments = attachmentsState(agent);
    attachments.get().attach({ type: "text", text: "kept" });
    expect(attachments.get().attachments).toHaveLength(1);
    attachments.get().remove(0);
    expect(attachments.get().attachments).toHaveLength(0);
    const temporary = temporaryChatState(agent);
    temporary.get().setTemporary(true);
    expect(temporary.get().temporary).toBe(true);
  });

  it("drives a composer: Enter sends and empties the field, Shift+Enter does not", async () => {
    const agent = client();
    const composer = composerState(agent, { maxInputTokens: 100 });
    expect(composer.get().canSend).toBe(false);
    composer.get().setValue("Hello");
    expect(composer.get().canSend).toBe(true);
    expect(composer.get().keyDown({ ...key("Enter"), shiftKey: true })).toBe(false);
    expect(composer.get().keyDown(key("Enter"))).toBe(true);
    expect(composer.get().value).toBe("");
    await vi.waitFor(() => expect(agent.store.get().messages).toHaveLength(2));
    composer.get().setValue("x".repeat(2000));
    expect(composer.get().overLimit).toBe(true);
    expect(composer.get().canSend).toBe(false);
  });

  it("refuses a file the composer does not take", async () => {
    const composer = composerState(client(), { accept: "text/*" });
    await composer.get().addFiles([new File(["x"], "a.exe", { type: "application/x-msdownload" })]);
    expect(composer.get().attachments).toHaveLength(0);
    expect(composer.get().rejected).toHaveLength(1);
    await composer.get().addFiles([new File(["x"], "a.txt", { type: "text/plain" })]);
    expect(composer.get().attachments.map((a) => a.name)).toEqual(["a.txt"]);
  });
});
