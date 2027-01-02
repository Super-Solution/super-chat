// Demo mode — a scripted transport, so the playground runs with no API key.
//
// The important property: this fakes the NETWORK, not the framework. It plugs in
// at the `Transport` seam, so the real OpenAI adapter still builds the request,
// parses the response, and maps tool calls; the real runtime still runs the tool
// loop, suspends on interactive cards, and assembles context. Only the bytes on
// the wire are canned.
//
// That makes it a genuine demonstration rather than a mockup — and it doubles as
// a check that the request we build is one a real endpoint would accept, since
// the script reads the request to decide what to answer.

import { estimateJsonTokens, estimateTokens, type Transport, type TransportRequest } from "@supersolutions/super-harness-core";

type ResponsesItem = {
  type: string;
  role?: string;
  content?: { type: string; text?: string }[];
  call_id?: string;
  name?: string;
  arguments?: string;
  output?: string;
};

type Step =
  /** `lead` is prose written before the call, in the same model response. */
  | { kind: "tool"; name: string; args: unknown; lead?: string }
  | { kind: "text"; text: string };

/**
 * A step may depend on what earlier tool calls in this turn returned, and on
 * what the person wrote (`text` is the newest user message as the adapter sent
 * it, quotes included).
 */
export type DemoStep = Step | ((outputs: unknown[], text: string) => Step);
export type DemoScript = { match: RegExp; steps: DemoStep[] };

// ── memory ─────────────────────────────────────────────────────────────────
// "Remember that…" and "Forget…" call core's `remember` tool, which writes to the playground's
// MemoryStore: the note beside the answer and the memory panel both read what really happened.

/** A stable key per topic, so saying it again updates the fact instead of adding a second one. */
function memoryKeyOf(text: string): string {
  if (/language|chinese|english|中文|英文|語言/i.test(text)) return "preferred-language";
  if (/short|brief|long|length|簡短|精簡|長度/i.test(text)) return "answer-length";
  if (/name|叫我|名字/i.test(text)) return "name";
  if (/time ?zone|時區/i.test(text)) return "time-zone";
  return "note";
}

/** The fact as the person said it, without the instruction around it. */
function memoryFactOf(text: string): string {
  const fact = text
    .replace(/^\s*(please\s+)?remember\s+(that\s+)?/i, "")
    .replace(/^\s*(請)?(幫我)?記住[：:，,\s]*/, "")
    .trim()
    .replace(/[.。！!]+$/, "");
  if (!fact) return text.trim();
  return /[\u3400-\u9fff]/.test(fact) ? `${fact}。` : `${fact.charAt(0).toUpperCase()}${fact.slice(1)}.`;
}

const MEMORY_SCRIPTS: DemoScript[] = [
  {
    match: /^\s*(please\s+)?forget\b|忘記|忘掉/i,
    steps: [
      (_o, text) => ({ kind: "tool", name: "remember", args: { key: memoryKeyOf(text), value: null } }),
      (_o, text) => ({ kind: "text", text: /[\u3400-\u9fff]/.test(text) ? "好，已經忘記了。" : "Done. I’ve forgotten that." }),
    ],
  },
  {
    match: /^\s*(please\s+)?remember\b|記住/i,
    steps: [
      (_o, text) => ({ kind: "tool", name: "remember", args: { key: memoryKeyOf(text), value: memoryFactOf(text) } }),
      (_o, text) => ({ kind: "text", text: /[\u3400-\u9fff]/.test(text) ? "好，我記住了。" : "Got it. I’ll keep that in mind." }),
    ],
  },
];

/** Scripts are keyed by a matcher over the user's message. First match wins. */
const SCRIPTS: DemoScript[] = [
  ...MEMORY_SCRIPTS,
  // ── rich prose ───────────────────────────────────────────────────────────
  // What a model writes when it is not using a card: headings, nested emphasis, lists, a task
  // list, a table, quotes, several kinds of code, links and a picture. Long enough to stream for a
  // few seconds, with the table and the code arriving after the opening paragraphs, which is when
  // selecting text and reading it back is hardest.
  {
    match: /markdown|rich answer|rich text|排版/i,
    steps: [
      {
        kind: "text",
        text:
          "## Rolling out the new billing flow\n\n" +
          "Short version: **ship it behind a flag, watch *three* numbers for a week, then remove the flag.** " +
          "The rest of this is the detail, with the commands you will need and what to expect. _Nothing here is irreversible_ until the last step.\n\n" +
          "### Before you start\n\n" +
          "- [x] Migration `0042_add_invoice_status` merged\n" +
          "- [x] Staging has the flag, default **off**\n" +
          "- [ ] On-call knows the rollback command\n" +
          "- [ ] Finance has seen the new invoice layout\n\n" +
          "### What to watch\n\n" +
          "| Metric | Healthy | Alarm | Owner |\n" +
          "|:--|--:|--:|:--|\n" +
          "| Checkout success rate | above 98.5% | below 97% | Payments |\n" +
          "| Invoice generation p95 | under 800 ms | over 2 s | Billing |\n" +
          "| Support tickets tagged `billing` | under 40 / day | over 90 / day | Support |\n\n" +
          "### Turn it on\n\n" +
          "```sh\n" +
          "# enable for 5% of accounts, then check the dashboard\n" +
          "flagctl set billing-v2 --percent 5 --env production\n" +
          "flagctl status billing-v2\n" +
          "```\n\n" +
          "The flag reads its rollout from this config, so a typo here is the usual cause of \"nothing happened\":\n\n" +
          "```json\n" +
          "{\n  \"flag\": \"billing-v2\",\n  \"rollout\": { \"percent\": 5, \"sticky\": true },\n  \"fallback\": null\n}\n" +
          "```\n\n" +
          "And the one code change, in TypeScript:\n\n" +
          "```ts\n" +
          "export async function createInvoice(account: Account): Promise<Invoice> {\n" +
          "  // Fall back to the old path for accounts outside the rollout.\n" +
          "  if (!flags.isOn(\"billing-v2\", account.id)) return legacyInvoice(account);\n" +
          "  const lines = await priceLines(account, { currency: \"USD\", rounding: 2 });\n" +
          "  return { id: nextId(), status: \"open\", lines, total: sum(lines) };\n" +
          "}\n" +
          "```\n\n" +
          "> A flag that is never removed is a second code path forever. Put the removal in the same ticket as the rollout.\n\n" +
          "Details live in the [runbook](https://example.com/runbooks/billing-v2) and in https://example.com/status. " +
          "The invoice mock-up is here: ![invoice layout](https://example.com/invoice.png). " +
          "If you change the rounding, the total is $T = \\sum_i p_i q_i$ and nothing else moves.\n\n" +
          "1. Turn it on for 5%.\n2. Wait a day, check the three numbers.\n3. Go to 25%, then 100%.\n4. Remove the flag.\n",
      },
    ],
  },
  {
    match: /中文|繁體|思考/i,
    steps: [
      {
        kind: "text",
        text:
          "先說結論：**可以上線，但要用旗標分批放量。** 我建議先放 5% 的帳號，觀察一天，再逐步放到全部。\n\n" +
          "### 為什麼這樣做\n\n" +
          "新的計費流程改動了發票產生的順序，舊流程的帳號不應該被影響。分批放量可以在出問題時快速回復，也能把客服的負擔分散開來。\n\n" +
          "- 第一天：5% 帳號，確認結帳成功率沒有下降\n- 第二到三天：25% 帳號，留意客服標記為「帳單」的案件數\n- 第四天起：全部帳號，並移除旗標\n\n" +
          "| 指標 | 正常 | 警戒 |\n|:--|--:|--:|\n| 結帳成功率 | 高於 98.5% | 低於 97% |\n| 發票產生 p95 | 低於 800 毫秒 | 高於 2 秒 |\n\n" +
          "```sh\nflagctl set billing-v2 --percent 5 --env production\n```\n",
      },
    ],
  },
  // ── streaming card ───────────────────────────────────────────────────────
  // Big enough that its arguments take a few seconds to arrive, so the table
  // visibly fills row by row instead of appearing whole at the end.
  {
    match: /shortlist|table of|表格/i,
    steps: [
      {
        kind: "tool",
        name: "visualize",
        args: {
          kind: "table",
          spec: {
            kind: "table",
            title: "Vendor shortlist",
            caption: "Annual cost at the quoted seat count. Score is the weighted rubric out of 100.",
            columns: [
              { key: "vendor", label: "Vendor" },
              { key: "region", label: "Data region" },
              { key: "sso", label: "SSO", pill: true },
              { key: "cost", label: "Annual cost", format: "currency", align: "right" },
              { key: "score", label: "Score", format: "number", align: "right" },
            ],
            rows: [
              { vendor: "Halcyon Systems", region: "EU (Frankfurt)", sso: "All plans", cost: 48200, score: 91 },
              { vendor: "Brightline", region: "EU (Dublin)", sso: "All plans", cost: 52900, score: 88 },
              { vendor: "Tessellate", region: "US + EU", sso: "Enterprise", cost: 39800, score: 84 },
              { vendor: "Quarry and Vale", region: "EU (Paris)", sso: "All plans", cost: 61500, score: 82 },
              { vendor: "Lumen Works", region: "US (Oregon)", sso: "Add-on", cost: 33100, score: 77 },
              { vendor: "Ostrander", region: "EU (Stockholm)", sso: "Enterprise", cost: 45750, score: 74 },
              { vendor: "Pinecrest Labs", region: "UK (London)", sso: "All plans", cost: 57300, score: 71 },
              { vendor: "Meridian Nine", region: "US + EU", sso: "Add-on", cost: 29900, score: 66 },
              { vendor: "Corvid", region: "APAC (Singapore)", sso: "Enterprise", cost: 41200, score: 62 },
              { vendor: "Saltmarsh", region: "US (Virginia)", sso: "None", cost: 24600, score: 48 },
            ],
          },
        },
      },
      {
        kind: "text",
        text:
          "Halcyon and Brightline are the two to take forward: both keep data in the EU and include SSO on every plan. " +
          "Tessellate is the value pick, but only if you were going to buy Enterprise anyway — SSO is gated there.",
      },
    ],
  },
  // ── legal ────────────────────────────────────────────────────────────────
  {
    match: /msa|contract|clause|liability exposure|review the|合約/i,
    steps: [
      { kind: "tool", name: "reviewContract", args: { document: "Vertex MSA" } },
      {
        kind: "tool",
        name: "visualize",
        args: {
          kind: "callout",
          spec: {
            kind: "callout",
            tone: "note",
            title: "Not legal advice",
            body: "This flags commercial risk in the drafting. It is not legal advice and does not replace review by a qualified lawyer in the governing jurisdiction.",
          },
        },
      },
      {
        kind: "text",
        text:
          "Three blockers, and clause 8.2 is the one to fight: it caps the customer's liability but leaves the supplier's unlimited. " +
          "The 90-day auto-renewal on a 24-month term is the second — that is unusually long and easy to miss.\n\n" +
          "The breach-notification wording says only “promptly”, which does not meet the 72-hour expectation you are almost certainly subject to.",
      },
    ],
  },
  {
    match: /exclude liability|can we exclude|enforceable|precedent|authority/i,
    steps: [
      { kind: "tool", name: "findPrecedent", args: { question: "excluding liability entirely in standard terms" } },
      {
        kind: "text",
        text:
          "Not entirely, no — not on your own standard terms. A clearly drafted exclusion can survive even a fundamental breach [[1]](ref:authority?cite=photo-production), but where you are contracting on written standard terms it still has to pass a reasonableness test [[2]](ref:authority?cite=ucta-s3), and a total exclusion rarely does.\n\n" +
          "A mutual cap at 12 months' fees, with carve-outs for death, personal injury and fraud, is the shape that normally holds.",
      },
    ],
  },
  // ── marketing ────────────────────────────────────────────────────────────
  {
    match: /funnel|losing people|drop.?off|conversion|轉換/i,
    steps: [
      { kind: "tool", name: "getFunnel", args: { period: "last 30 days" } },
      {
        kind: "text",
        text:
          "Activation is where it goes wrong: only 39% of people who sign up finish setup, and every stage after that is healthy by comparison. " +
          "Fixing signup→activated is worth more than doubling traffic — the same visitors would produce roughly 60% more paying users.",
      },
    ],
  },
  {
    match: /competitor|northwind|acme|positioning|compare against|vs\b/i,
    steps: [
      { kind: "tool", name: "compareCompetitors", args: { against: ["Northwind", "Acme"] } },
      {
        kind: "text",
        text:
          "Your wedge is SSO on every plan and an eight-minute time-to-value — Northwind gates SSO behind Enterprise and takes two days to onboard.\n\n" +
          "SOC 2 is the one place you are genuinely behind, and it is the thing that will cost you enterprise deals until it lands.",
      },
    ],
  },
  {
    match: /channel|campaign|ctr|cac|traffic/i,
    steps: [
      { kind: "tool", name: "getCampaign", args: { period: "last 30 days" } },
      {
        kind: "text",
        text:
          "Email converts at 22.8% — five times paid search — but it is only 4,300 visits. The volume is in organic; the efficiency is in email. " +
          "Paid social is the one to cut: lowest conversion and the highest cost per acquisition.",
      },
    ],
  },
  // ── document edit ────────────────────────────────────────────────────────
  // An interactive card SUSPENDS the run, which is the whole point: nothing is
  // written until the answer comes back. So this script ends at the review —
  // there is no "and then" until the user has decided.
  {
    match: /tighten|redline|revise|edit the|rewrite|修改|改一下/i,
    steps: [
      {
        kind: "tool",
        name: "visualize",
        args: {
          kind: "editreview",
          spec: {
            kind: "editreview",
            docId: "doc_demo_1",
            title: "Vendor review",
            revision: 1,
            summary: "Name the supplier, and caveat the recommendation on the audit.",
            hunks: [
              {
                index: 0,
                block: 3,
                removed: ["The **cheaper** option fails the SSO requirement outright. Closing that"],
                added: ["Supplier A fails the SSO requirement outright. Closing that"],
              },
              {
                index: 1,
                block: 7,
                removed: ["Proceed with the second supplier and hold 10% of year one against the"],
                added: ["Proceed with Supplier B, subject to the audit, and hold 10% of year one against the"],
              },
            ],
          },
        },
      },
    ],
  },

  // ── outbound ─────────────────────────────────────────────────────────────
  {
    match: /email|mail|寄給|寄一封|covering note|send it to/i,
    steps: [
      {
        kind: "tool",
        name: "visualize",
        args: {
          kind: "email",
          spec: {
            kind: "email",
            to: ["counsel@example.com"],
            subject: "Vendor review — redline for your read",
            body: "Hi,\n\nThe vendor review is attached, with the SSO gap called out and the recommendation caveated on the audit.\n\nThanks",
          },
        },
      },
      {
        kind: "text",
        text: "Drafted the covering note. Nothing is sent until you send it — download the .eml or open it in your mail client.",
      },
    ],
  },

  // ── document artifact ────────────────────────────────────────────────────
  // The P0 loop in one script: the agent produces something the user keeps,
  // reads in a previewer, and can point at to ask the next question.
  {
    match: /draft|write up|document|artifact|寫一份|草稿|文件/i,
    steps: [
      {
        kind: "tool",
        name: "visualize",
        args: {
          kind: "document",
          spec: {
            kind: "document",
            docId: "doc_demo_1",
            title: "Vendor review",
            revision: 1,
            markdown: [
              "# Vendor review",
              "",
              "Two shortlisted suppliers, scored against the criteria agreed in March.",
              "",
              "## Findings",
              "",
              "The **cheaper** option fails the SSO requirement outright. Closing that",
              "gap later costs more than the difference in list price, so it is not a",
              "saving.",
              "",
              "- Coverage: 18 of 22 requirements met",
              "- Blocking gap: no SSO on non-admin seats",
              "- Exit clause: 90 days, uncapped",
              "",
              "## Recommendation",
              "",
              "Proceed with the second supplier and hold 10% of year one against the",
              "outstanding audit.",
            ].join("\n"),
          },
        },
      },
      {
        kind: "text",
        text: "Drafted it as a document rather than a reply — it is something you will come back to. Select any part of it to ask about that section specifically.",
      },
    ],
  },
  {
    match: /gdpr|compliance|soc ?2|readiness|合規/i,
    steps: [
      { kind: "tool", name: "checkCompliance", args: { framework: "gdpr" } },
      {
        kind: "tool",
        name: "visualize",
        args: {
          kind: "callout",
          spec: {
            kind: "callout",
            tone: "warning",
            title: "Two blockers before you can claim readiness",
            body: "Missing DPAs and an outdated transfer mechanism are both hard failures, not documentation gaps. Neither can be closed retroactively.",
          },
        },
      },
      { kind: "text", text: "Five of seven are in place. The two vendor items are the blockers — everything else is process documentation." },
    ],
  },
  {
    match: /price action|candle|60 days|chart of|走勢|K ?線/i,
    steps: [
      { kind: "tool", name: "getHistory", args: { symbol: "SUI", days: 60 } },
      {
        kind: "text",
        text:
          "SUI ran from about $2.81 to $3.71 over the 60 days — roughly +32%, but not in a straight line. " +
          "The band between $3.10 and $3.30 got tested repeatedly on the way up, which is usually where a pullback finds support.\n\n" +
          "Worth saying plainly: this is the demo feed, not real market data.",
      },
    ],
  },
  {
    match: /compare|comparison|vs\.?\s|比較/i,
    steps: [
      { kind: "tool", name: "compareInstruments", args: { symbols: ["SUI", "SOL", "NVDA"], days: 90 } },
      {
        kind: "text",
        text:
          "Over 90 days SUI leads, SOL is close behind, and NVDA lags — but note the three are not comparable risk. " +
          "The normalised chart above is the honest view; the raw prices in the table are not.",
      },
    ],
  },
  {
    match: /starts with s|which one|ambiguous|哪一個/i,
    steps: [
      { kind: "tool", name: "listInstruments", args: { query: "S" } },
      {
        kind: "tool",
        name: "visualize",
        args: {
          kind: "choice",
          spec: {
            kind: "choice",
            title: "Which one did you mean?",
            prompt: "Three instruments start with S.",
            options: [
              { id: "SUI", label: "Sui (SUI)", description: "Layer 1 · crypto" },
              { id: "SOL", label: "Solana (SOL)", description: "Layer 1 · crypto" },
              { id: "SNAP", label: "Snap Inc. (SNAP)", description: "Equity — not in this demo feed", disabled: true, disabledReason: "Not in the demo dataset" },
            ],
          },
        },
      },
      { kind: "tool", name: "getQuote", args: { symbol: "SOL" } },
      { kind: "text", text: "Solana it is — $178.20, down 0.8% on the day." },
    ],
  },
  {
    match: /alert|notify|提醒|通知/i,
    steps: [
      { kind: "tool", name: "createAlert", args: { symbol: "SUI", price: 5, direction: "above" } },
      { kind: "text", text: "Done — the alert is live and will fire once, then expire in 30 days." },
    ],
  },
  {
    match: /deep research|research pass|深入研究/i,
    steps: [
      { kind: "tool", name: "loadSkill", args: { id: "deep-research" } },
      {
        kind: "tool",
        name: "visualize",
        args: {
          kind: "progress",
          spec: {
            kind: "progress",
            title: "Crypto market structure — research plan",
            steps: [
              { label: "Where does liquidity actually sit?", status: "done", detail: "CEX vs DEX split" },
              { label: "Who are the marginal buyers?", status: "active" },
              { label: "What breaks the current regime?", status: "pending" },
            ],
          },
        },
      },
      {
        kind: "text",
        text:
          "I pulled the deep-research skill and decomposed the question into three parts. " +
          "Step one is done; the card above updates in place as the rest complete.",
      },
    ],
  },
  {
    match: /timeline|visuali[sz]e|show me|畫|視覺化/i,
    steps: [
      {
        kind: "tool",
        name: "visualize",
        args: {
          kind: "timeline",
          spec: {
            kind: "timeline",
            title: "How I'd research a new token",
            events: [
              { at: "Hour 0", label: "Read the contract", detail: "Mint authority, upgrade keys, fee hooks", tone: "info" },
              { at: "Hour 1", label: "Map the holders", detail: "Concentration, unlock schedule", tone: "warning" },
              { at: "Hour 2", label: "Trace the liquidity", detail: "Depth, who owns the LP, lock status" },
              { at: "Day 1", label: "Watch it trade", detail: "Real volume vs wash", tone: "neutral" },
              { at: "Day 3", label: "Decide", detail: "Size to the worst case, not the pitch", tone: "positive" },
            ],
          },
        },
      },
      { kind: "text", text: "That's the order I'd work in — contract first, price last. Price is the least informative signal early on." },
    ],
  },
];

const FALLBACK: Step[] = [
  {
    kind: "tool",
    name: "visualize",
    args: {
      kind: "stats",
      spec: {
        kind: "stats",
        title: "Demo mode",
        items: [
          { label: "Provider", value: "scripted" },
          { label: "Runtime", value: "real" },
          { label: "Cards", value: 13, format: "number" },
        ],
      },
    },
  },
  {
    kind: "text",
    text:
      "You're in demo mode — responses are scripted, but everything below the provider is real: " +
      "request building, the tool loop, card suspension, and context assembly.\n\n" +
      "Try one of the example prompts for a fuller script, or add an `OPENAI_API_KEY` " +
      "(or switch the transport to BYOK) for a live model.",
  },
];

/** Index of the newest user message in the Responses `input` array. */
function lastUserIndex(input: ResponsesItem[]): number {
  for (let i = input.length - 1; i >= 0; i -= 1) {
    const item = input[i];
    if (item?.type === "message" && item.role === "user") return i;
  }
  return -1;
}

function lastUserText(input: ResponsesItem[]): string {
  const i = lastUserIndex(input);
  return i === -1 ? "" : (input[i]?.content ?? []).map((c) => c.text ?? "").join(" ");
}

/**
 * How far into the current script we are: tool results produced SINCE the last
 * user message.
 *
 * Counting them across the whole history is wrong — on turn two the previous
 * turn's tool outputs are still in `input`, and the script jumps straight to its
 * last step. (That is exactly what happened the first time.)
 */
function stepIndex(input: ResponsesItem[]): number {
  const from = lastUserIndex(input);
  return input.slice(from + 1).filter((i) => i.type === "function_call_output").length;
}

/** Parsed outputs of the tool calls made since the last user message. */
function outputsSinceUser(input: ResponsesItem[]): unknown[] {
  return input
    .slice(lastUserIndex(input) + 1)
    .filter((i) => i.type === "function_call_output")
    .map((i) => {
      try {
        return JSON.parse(i.output ?? "null") as unknown;
      } catch {
        return i.output;
      }
    });
}

let seq = 0;

/**
 * Resolve after `ms`, but reject early if `signal` aborts — a canned delay
 * must not outlast the user hitting Stop.
 */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * A transport that answers from a script instead of the network.
 *
 * `latencyMs` is deliberate: an instant reply hides every loading state, and the
 * point of a demo is to show what the UI does while it waits.
 */
export function createDemoTransport(
  opts: { latencyMs?: number; argPaceMs?: number; scripts?: DemoScript[]; fallback?: DemoStep[]; onModelCall?: () => void } = {},
): Transport {
  const latency = opts.latencyMs ?? 420;
  const scripts: DemoScript[] = opts.scripts ?? SCRIPTS;
  const fallback: DemoStep[] = opts.fallback ?? FALLBACK;

  return {
    kind: "custom",
    credentialSafe: true,
    async fetch(req: TransportRequest): Promise<Response> {
      await delay(latency, req.signal);

      // Uploads get a fake file id, so the attach flow works keyless too.
      if (req.path === "/files" && req.method === "POST") {
        seq += 1;
        const upload = req.body as { files?: { filename?: string; data?: Uint8Array }[] } | undefined;
        const file = upload?.files?.[0];
        return new Response(
          JSON.stringify({
            id: `file_demo_${seq}`,
            object: "file",
            bytes: file?.data?.length ?? 0,
            created_at: Date.now() / 1000,
            filename: file?.filename ?? "demo",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      const body = (req.body ?? {}) as { model?: string; input?: ResponsesItem[]; stream?: boolean; tools?: { name?: string }[] };
      const input = body.input ?? [];
      const text = lastUserText(input);
      opts.onModelCall?.();
      const script = scripts.find((s) => s.match.test(text))?.steps ?? fallback;
      const planned = script[Math.min(stepIndex(input), script.length - 1)] ?? script[script.length - 1]!;
      const scripted = typeof planned === "function" ? planned(outputsSinceUser(input), text) : planned;
      // A temporary chat hides the memory tools: a model would answer instead of calling one.
      const step: Step =
        scripted.kind === "tool" && scripted.name === "remember" && !body.tools?.some((t) => t.name === "remember")
          ? { kind: "text", text: /[\u3400-\u9fff]/.test(text) ? "這是臨時對話，記憶功能是關著的，所以這次說的我不會記下來。" : "This is a temporary chat, so memory is off and I won’t keep that." }
          : scripted;
      const lead = step.kind === "tool" ? step.lead : undefined;

      seq += 1;
      const id = `resp_demo_${seq}`;
      // Usage is what this transport reports, so it is what metering records. Estimated from the
      // request the adapter actually built and the reply this script sends back, with core's own
      // counter: it grows with the conversation and the tool results, as a real bill would, and the
      // same request always reports the same number.
      const inputTokens = estimateJsonTokens(body);
      const outputTokens = step.kind === "tool" ? estimateJsonTokens(step.args) + estimateTokens(lead ?? "") : estimateTokens(step.text);
      const usage = { input_tokens: inputTokens, output_tokens: outputTokens, total_tokens: inputTokens + outputTokens };

      const payload =
        step.kind === "tool"
          ? {
              id,
              object: "response",
              created_at: Date.now() / 1000,
              model: body.model ?? "demo",
              status: "completed",
              output: [
                ...(lead ? [{ type: "message", role: "assistant", content: [{ type: "output_text", text: lead }] }] : []),
                {
                  type: "function_call",
                  call_id: `call_demo_${seq}`,
                  name: step.name,
                  arguments: JSON.stringify(step.args),
                },
              ],
              usage,
            }
          : {
              id,
              object: "response",
              created_at: Date.now() / 1000,
              model: body.model ?? "demo",
              status: "completed",
              output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: step.text }] }],
              usage,
            };

      // Streaming mode asks for SSE; emit the same content as a minimal event
      // sequence so the adapter's stream path is exercised too, not bypassed.
      // Tool arguments stream in fragments, as a real model's do, so a card
      // can be drawn while its spec is still arriving.
      if (req.stream) {
        const argChunks = step.kind === "tool" ? chunkArgs(JSON.stringify(step.args)) : [];
        const events =
          step.kind === "tool"
            ? [
                { type: "response.created", sequence_number: 1, response: { ...payload, output: [] } },
                ...(lead ? chunk(lead).map((delta) => ({ type: "response.output_text.delta", sequence_number: 1, delta })) : []),
                {
                  type: "response.output_item.added",
                  sequence_number: 2,
                  item: { type: "function_call", id: `item_${seq}`, call_id: `call_demo_${seq}`, name: step.name, arguments: "" },
                },
                ...argChunks.map((delta, i) => ({
                  type: "response.function_call_arguments.delta",
                  sequence_number: 3 + i,
                  item_id: `item_${seq}`,
                  delta,
                })),
                {
                  type: "response.function_call_arguments.done",
                  sequence_number: 3 + argChunks.length,
                  item_id: `item_${seq}`,
                  arguments: JSON.stringify(step.args),
                },
                { type: "response.completed", sequence_number: 4 + argChunks.length, response: payload },
              ]
            : [
                { type: "response.created", sequence_number: 1, response: { ...payload, output: [] } },
                ...chunk(step.text).map((delta, i) => ({ type: "response.output_text.delta", sequence_number: 2 + i, delta })),
                { type: "response.completed", sequence_number: 99, response: payload },
              ];

        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            for (const e of events) {
              if (req.signal?.aborted) {
                controller.error(new DOMException("Aborted", "AbortError"));
                return;
              }
              controller.enqueue(encoder.encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
              // Pace the deltas so streaming is visibly streaming — but a
              // Stop mid-pace should cut the wait short, not run it to the end.
              const pace =
                e.type === "response.output_text.delta" ? 18 : e.type === "response.function_call_arguments.delta" ? (opts.argPaceMs ?? 24) : 0;
              if (pace) {
                try {
                  await delay(pace, req.signal);
                } catch {
                  controller.error(new DOMException("Aborted", "AbortError"));
                  return;
                }
              }
            }
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
      }

      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    },
  };
}

/**
 * Split serialized arguments into token-sized fragments. By code point, not
 * UTF-16 unit: a fragment ending in half a surrogate pair would be encoded on
 * the wire as U+FFFD and corrupt the arguments for real.
 */
function chunkArgs(json: string, size = 12): string[] {
  const chars = Array.from(json);
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(""));
  return out;
}

/** Split text into word-ish chunks so the stream looks like a model, not a paste. */
function chunk(text: string): string[] {
  const parts = text.match(/\S+\s*/g) ?? [text];
  const out: string[] = [];
  for (let i = 0; i < parts.length; i += 2) out.push(parts.slice(i, i + 2).join(""));
  return out;
}
