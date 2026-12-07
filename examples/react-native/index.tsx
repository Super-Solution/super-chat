import { useState } from "react";
import { Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { registerRootComponent } from "expo";
import { AgentClient } from "@supersolutions/super-chat-client";
import { ContextBuilder, SkillRegistry, ToolRegistry, createMemoryThreadStore } from "@supersolutions/super-chat-core";
import { createOpenAIProvider } from "@supersolutions/super-chat-core/openai";
import { AgentProvider, Composer, Thread, useChatTheme } from "@supersolutions/super-chat-react-native";

const encoder = new TextEncoder();
const provider = createOpenAIProvider({
  dialect: "chat",
  transport: {
    kind: "custom",
    credentialSafe: true,
    async fetch({ signal }) {
      const response = ["This is a sample reply. ", "The network transport was replaced with a local stream. ", "輸入範例 👋"];
      let index = 0;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          await new Promise(resolve => setTimeout(resolve, 450));
          if (signal?.aborted) { controller.close(); return; }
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

function Example() {
  const [draft, setDraft] = useState("");
  const theme = useChatTheme();
  const [client] = useState(() => new AgentClient({
    provider, model: "sample", mode: "stream", threadStore: createMemoryThreadStore(),
    contextBuilder: new ContextBuilder({ identity: "Sample conversation", skills: new SkillRegistry(), contextWindow: 8192 }),
    tools: new ToolRegistry(), toolResolution: { presets: [] },
  }));
  return <SafeAreaProvider>
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.surface }}>
      <AgentProvider client={client}>
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" style={{ color: theme.text, padding: 16, fontSize: 20, fontWeight: "700" }}>Sample conversation</Text>
          <Thread empty={<Text style={{ color: theme.muted }}>Send a message to try the local sample stream.</Text>} />
          <Composer value={draft} onChangeText={setDraft} />
        </View>
      </AgentProvider>
    </SafeAreaView>
  </SafeAreaProvider>;
}

registerRootComponent(Example);
