// The memory extractor, keyless: a scripted stand-in for the cheap model `createMemoryExtractor`
// calls after each turn. Like the demo transport it fakes only the network: the real OpenAI adapter
// builds the structured-output request, and the real extractor normalizes keys, merges against the
// kept facts and queues what survives as "Suggested" in the Memory sheet.
//
// The "model" here reads the last thing the person said and proposes a fact for a few plain
// patterns ("I'm a…", "I live in…", "I work at…", "我是…", "我住在…"). Anything else: no facts.

import { createMemoryExtractor, createOpenAIProvider, type MemoryStore, type Transport } from "@supersolutions/super-harness-core";

type Fact = { key: string; value: string };

const PATTERNS: { match: RegExp; fact: (m: RegExpMatchArray) => Fact }[] = [
  { match: /\b[Ii] (?:live|am based) in (\p{Lu}[\p{L}'-]*(?: \p{Lu}[\p{L}'-]*)*)/u, fact: (m) => ({ key: "home-city", value: `Lives in ${tidy(m[1]!)}.` }) },
  { match: /\b[Ii] work (?:at|for) (\p{Lu}[\p{L}\p{N}&'-]*(?: \p{Lu}[\p{L}\p{N}&'-]*)*)/u, fact: (m) => ({ key: "workplace", value: `Works at ${tidy(m[1]!)}.` }) },
  { match: /\b[Ii](?:'m|’m| am) (?:a|an) ([\p{Ll}-]+(?: [\p{Ll}-]+)?)/u, fact: (m) => ({ key: "about-me", value: `Is ${/^[aeiou]/i.test(m[1]!) ? "an" : "a"} ${tidy(m[1]!)}.` }) },
  { match: /我住在([\p{Script=Han}]{2,12})/u, fact: (m) => ({ key: "home-city", value: `住在${m[1]}。` }) },
  { match: /我在([\p{Script=Han}\p{L}]{2,16})(?:工作|上班)/u, fact: (m) => ({ key: "workplace", value: `在${m[1]}工作。` }) },
  { match: /我是(?:一[個名位])?([\p{Script=Han}]{2,12})/u, fact: (m) => ({ key: "about-me", value: `是${m[1]}。` }) },
];

const tidy = (s: string) => s.trim().replace(/[.,!?。！？]+$/, "");

/** What the scripted model proposes for the newest `user:` line of the extraction prompt. */
export function demoFacts(prompt: string): Fact[] {
  const said = prompt.split("\n").filter((l) => l.startsWith("user: ")).at(-1)?.slice(6) ?? "";
  for (const p of PATTERNS) {
    const m = said.match(p.match);
    if (m) return [p.fact(m)];
  }
  return [];
}

function extractionTransport(): Transport {
  return {
    kind: "custom",
    credentialSafe: true,
    async fetch(req) {
      const body = (req.body ?? {}) as { model?: string; input?: { content?: { text?: string }[] }[] };
      const prompt = (body.input ?? []).flatMap((i) => i.content ?? []).map((c) => c.text ?? "").join("\n");
      const text = JSON.stringify({ facts: demoFacts(prompt) });
      return new Response(
        JSON.stringify({
          id: "resp_demo_memory",
          object: "response",
          created_at: Date.now() / 1000,
          model: body.model ?? "demo",
          status: "completed",
          output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
          usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  };
}

/** The playground's extractor: scripted, and asking the person before anything is kept. */
export function createDemoMemoryExtractor(store: MemoryStore) {
  return createMemoryExtractor({
    provider: createOpenAIProvider({ transport: extractionTransport(), dialect: "responses", id: "demo-memory" }),
    model: "demo-memory",
    store,
    // approval defaults to "queue": suggestions wait in the Memory sheet's "Suggested".
    onError: (e) => console.warn("[memory extractor]", e),
  });
}
