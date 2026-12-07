import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { registerRootComponent } from "expo";
import { AgentClient, serverRunConfig, type TurnRunner } from "@supersolutions/super-chat-client";
import { ContextBuilder, SkillRegistry, ToolRegistry, createMemoryThreadStore, type BuiltinCard, type Card, type CardAction, type Message } from "@supersolutions/super-chat-core";
import { createOpenAIProvider } from "@supersolutions/super-chat-core/openai";
import { AgentProvider, CardHost, Composer, Thread, useChatTheme } from "@supersolutions/super-chat-react-native";

const encoder = new TextEncoder();
const sampleImage = "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAA3klEQVR42u2YsQ6EMAiG0fiCjPeEHX20y8233GByMba20AqCgbHT95G/oJ3eny94rhmcVwiEQAiEgFohJscCG33usPhq/Lq+nAn86XN0BxFq0psWoNAbjVA99NYFiI1XjRBiKo7wcXoAmKT/B3L0M7gOenGBnOngs52zQq8n0OxoUYZbUgKsPCCmPnopgb40m/saVaAXESBOTKMCmuHhCVCWkT496RJXuPegt9C3BSpYRTFl+poAdzuOzPKLBUYWu34tFi7iNQK+Gl+O0F05lh2jEC9zIRACIRACDxb4AeSMhZRlAn2GAAAAAElFTkSuQmCC";
const cardSpecs: BuiltinCard[] = [
  { kind: "chart", title: "Sample trend", series: [{ name: "Series A", points: [["Mon", 14], ["Tue", 22], ["Wed", 19], ["Thu", 35]] }] },
  { kind: "funnel", title: "Sample funnel", stages: [{ label: "Started", value: 90 }, { label: "Finished", value: 32 }] },
  { kind: "gauge", title: "Sample gauge", label: "Progress", value: 68, min: 0, max: 100 },
  { kind: "media", title: "Sample media", items: [{ url: `data:image/png;base64,${sampleImage}`, alt: "Synthetic sample image", width: 64, height: 40 }] },
  { kind: "confirm", title: "Save sample report?", summary: [{ label: "Report", value: "Quarterly review" }] },
  { kind: "choice", title: "Choose an interval", options: [{ id: "day", label: "Daily" }, { id: "week", label: "Weekly" }] },
  { kind: "form", title: "Name your report", fields: [{ name: "name", label: "Report name", type: "text", required: true }] },
  { kind: "editreview", title: "Review sample edit", docId: "sample", revision: 1,
    hunks: [{ index: 0, block: 0, removed: ["Draft"], added: ["Ready for review"] }] },
  { kind: "markdown", title: "Sample note", body: "## Overview\nThe weekly total increased." },
  { kind: "callout", title: "Sample callout", tone: "info", body: "The next report is due Monday." },
  { kind: "table", title: "Sample table", columns: [{ key: "period", label: "Period" }, { key: "value", label: "Value" }],
    rows: [{ period: "Monday", value: 14 }, { period: "Tuesday", value: 22 }] },
  { kind: "code", title: "Sample code", language: "ts", code: "const total = 36;" },
  { kind: "stats", title: "Sample statistics", items: [{ label: "Total", value: 36, delta: 8 }] },
  { kind: "keyvalue", title: "Sample details", items: [{ label: "State", value: "Ready" }] },
  { kind: "timeline", title: "Sample timeline", events: [{ at: "2026-12-07", label: "Report requested" }] },
  { kind: "progress", title: "Sample progress", steps: [{ label: "Collect data", status: "done" }], fraction: 0.5 },
  { kind: "checklist", title: "Sample checklist", items: [{ label: "Read report", status: "todo" }] },
  { kind: "citations", title: "Sample sources", items: [{ title: "Weekly sample", source: "Local fixture" }] },
  { kind: "document", title: "Sample document", docId: "sample", revision: 1, markdown: "## Summary\nThe report is ready." },
  { kind: "email", subject: "Sample email", to: ["reports@example.test"], body: "The report is ready to review." },
  { kind: "comparison", title: "Sample comparison", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
    criteria: [{ label: "Reports", values: { a: 2, b: 4 } }] },
  { kind: "diff", title: "Sample diff", before: "Draft", after: "Ready for review" },
  { kind: "tree", title: "Sample outline", nodes: [{ label: "Report", children: [{ label: "Summary" }] }] },
];
const cardSamples: Card[] = [
  ...cardSpecs.map(spec => ({ id: spec.kind, spec })),
  { id: "broken", spec: { kind: "chart", title: "Invalid chart fixture", series: "invalid" } },
];

const sampleHistory = (): Message[] => Array.from({ length: 1_000 }, (_, index) => ({
  id: `sample-${index}`,
  role: index % 2 ? "assistant" : "user",
  parts: [{ type: "text", text: `Synthetic history message ${index + 1}` }],
}));
function sampleProvider() {
  let interrupted = false;
  return createOpenAIProvider({
    dialect: "chat",
    transport: {
      kind: "custom",
      credentialSafe: true,
      async fetch({ body, signal }) {
        const response = ["This is a sample reply. ", "The network transport was replaced with a local stream. ", "輸入範例 👋"];
        const request = body as { messages?: { role?: string; content?: unknown }[] } | undefined;
        const lastUserMessage = request?.messages?.findLast(message => message.role === "user");
        const delayMs = lastUserMessage?.content === "Slow reply" ? 2_500 : 450;
        const failOnce = lastUserMessage?.content === "Retry example" && !interrupted;
        let index = 0;
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            await new Promise(resolve => setTimeout(resolve, delayMs));
            if (signal?.aborted) { controller.close(); return; }
            if (failOnce && index === 1) {
              interrupted = true;
              controller.error(new Error("Scripted stream interruption"));
              return;
            }
            const content = response[index++];
            if (content !== undefined) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`));
              return;
            }
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
            controller.close();
          },
        });
        // Native Fetch polyfills may only accept buffered bodies in the Response
        // constructor. The test transport supplies its local stream explicitly.
        const result = new Response(null, { headers: { "content-type": "text/event-stream" } });
        Object.defineProperty(result, "body", { value: stream });
        return result;
      },
    },
  });
}

function sampleServerThread() {
  let turnNumber = 0;
  let liveRunId: string | undefined;
  const runner: TurnRunner = async function* (_messages, config, turn) {
    if (turn.kind === "resume") {
      const runId = liveRunId;
      if (!runId) return;
      yield { type: "run-snapshot", parts: [{ type: "text", text: "The existing reply was restored." }], cards: [] };
      yield { type: "text-delta", delta: " The server sent one completed answer." };
      liveRunId = undefined;
      yield { type: "run-finish", runId, finishReason: "stop", usage: {}, steps: 1 };
      return;
    }

    const runId = `sample-server-${++turnNumber}`;
    liveRunId = runId;
    yield { type: "run-start", runId, mode: "stream" };
    yield { type: "text-delta", delta: "Partial reply before disconnect." };
    await new Promise(resolve => setTimeout(resolve, 400));
    if (turn.stopRequested) liveRunId = undefined;
    if (config.signal?.aborted) return;
    throw new Error("Scripted server disconnect");
  };
  return { client: new AgentClient(serverRunConfig({ runner })), recovery: { shouldResume: () => Boolean(liveRunId) } };
}

const pages = ["Conversation", "Cards", "Long history", "Server recovery"] as const;
type Page = (typeof pages)[number];

function ExampleThread({ long, recovering }: { long: boolean; recovering: boolean }) {
  const [draft, setDraft] = useState("");
  const theme = useChatTheme();
  const [server] = useState(() => recovering ? sampleServerThread() : undefined);
  const [client] = useState(() => server?.client ?? new AgentClient({
    provider: sampleProvider(), model: "sample", mode: "stream", threadStore: createMemoryThreadStore(),
    contextBuilder: new ContextBuilder({ identity: "Sample conversation", skills: new SkillRegistry(), contextWindow: 8192 }),
    tools: new ToolRegistry(), toolResolution: { presets: [] },
    initialMessages: long ? sampleHistory() : undefined,
  }));
  return <AgentProvider client={client}>
    <View style={{ flex: 1 }}>
      <Thread recovery={server?.recovery} empty={<Text style={{ color: theme.muted }}>
        {recovering ? "Send a message to simulate a dropped stream, then tap Retry." : "Send a message to try the local sample stream."}
      </Text>} />
      <Composer value={draft} onChangeText={setDraft} onAddAttachment={() => client.attach({
        type: "image", mediaType: "image/png", source: { kind: "base64", data: sampleImage },
      })} />
    </View>
  </AgentProvider>;
}

function ExampleCards() {
  const [actions, setActions] = useState<Record<string, CardAction>>({});
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 10, padding: 16 }}>
    {cardSamples.map(card => <CardHost key={card.id} card={{ ...card, action: actions[card.id] }}
      onRespond={action => setActions(previous => previous[action.cardId] ? previous : {
        ...previous, [action.cardId]: { ...action, at: Date.now() },
      })} />)}
  </ScrollView>;
}

function Example() {
  const [page, setPage] = useState<Page>("Conversation");
  const theme = useChatTheme();
  return <SafeAreaProvider>
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.surface }}>
      <Text accessibilityRole="header" style={{ color: theme.text, padding: 16, fontSize: 20, fontWeight: "700" }}>Sample conversation</Text>
      <View accessibilityRole="tablist" style={{ flexDirection: "row", flexWrap: "wrap", paddingHorizontal: 12, gap: 6 }}>
        {pages.map(item => (
          <Pressable key={item} accessibilityRole="tab" accessibilityState={{ selected: item === page }}
            onPress={() => setPage(item)} style={{ justifyContent: "center", minHeight: 48, paddingHorizontal: 10,
              borderRadius: 10, backgroundColor: item === page ? theme.userMessage : theme.surface }}>
            <Text style={{ color: theme.text }}>{item}</Text>
          </Pressable>
        ))}
      </View>
      {page === "Cards" ? <ExampleCards /> : <ExampleThread key={page} long={page === "Long history"} recovering={page === "Server recovery"} />}
    </SafeAreaView>
  </SafeAreaProvider>;
}

registerRootComponent(Example);
