# Roadmap

2026-10-21 起草，2026-12-16 依 0.9.0 的實際狀態更新，同日再更新：路線圖上進行中的 PR 全部 merge 進 main（尚未發佈）。這份文件記錄接下來要做什麼、怎麼做、先後順序。視覺決策的來源是 Design 畫布「SuperChat Materials」，load-bearing 的設計決策仍以 [HANDOFF.md](HANDOFF.md) 和 [UI-SPEC.md](UI-SPEC.md) 為準；每個版本實際交付了什麼，以 [CHANGELOG.md](../CHANGELOG.md) 為準。

原稿寫在 `kit-v04` 分支上，以「v0.4 → v0.6」為範圍。那時的版號是舊版號；2026-11-07 版號重設後，npm 上的版本從 0.6.0 重新起算。所以下面的 v0.4、v0.5、v0.6 是**里程碑名稱**，不是 npm 版本。各項實際在哪個 npm 版本出貨，寫在狀態欄裡。

**狀態標記：**

| 標記 | 意思 |
| --- | --- |
| 已完成 | 已在 main，而且已經發佈（標出 npm 版本） |
| 已完成（未發佈） | 已 merge 進 main，排在下一個版本發佈，內容見 CHANGELOG 的 Unreleased |
| 進行中 | 現在有人在做，PR 尚未 merge |
| 下一步 | 還沒開工，排在進行中的項目之後 |
| 待 CTO 決定 | 卡在一個設計決策，決定之前不開工 |
| 之後 | 需要真模型、真機或人工檢視，CI 跑不了，排在後面 |

---

## 一覽

| 項目 | 狀態 | 備註 |
| --- | --- | --- |
| 4.1 Composer：`useComposer()` 和 primitives | 已完成 0.8.0 | Milo、SupWallet 改用 `useComposer`，Counsel 有能引用文件的輸入框 |
| 4.1 Composer：`.RichInput` | 已完成（未發佈） | #64；`AgentInput` 建在 primitives 上，標記 deprecated |
| 4.2 `defineCardKind`（原稿的 `defineCard`） | 已完成 0.8.0 | 從 schema 推導型別檢查；內建卡與 plugin 卡都走它 |
| 4.2 缺 renderer 的 dev 警告、`useInteractiveKinds` 讀 registry | 已完成 0.8.0 | 補上 `e126100` 留下的缺口 |
| 4.2 SupWallet 卡改成註冊的互動 kind | 已完成 0.8.0 | `supwallet-action`：確認會暫停 run，確認後換成收據 |
| 4.2 Card primitives、`defineCardView`、custom cards 指南、`defineCard` skill | 已完成（未發佈） | #65 |
| 4.3 Flavor（B Instrument、C Tactile） | 待 CTO 決定 | 見「待決」第 1、2 項 |
| 4.4 真模型評測 `evals/` | 之後 | |
| 4.5 `AGENTS.md`、`llms.txt` | 已完成 0.8.0 | |
| 4.5 Claude Code skill | 已完成（未發佈） | #65 的 `skills/define-card` |
| 5.1 `layout` kind | 已完成（未發佈） | #71 |
| 5.2 卡片資料綁定 `source` | 已完成（未發佈） | #71；經由 `invokeTool` 的 `origin: "card"` |
| 5.3 `CardCatalog` | 已完成（未發佈） | #71；B、C 版本等 4.3 |
| 6.1 `defineAction` | 已完成（未發佈） | #63 |
| 6.2 `createMcpServer` | 已完成（未發佈） | #63；暴露非 read 動作時必須給 `authorize` |
| 6.3 SupWallet MCP 示範 | 已完成（未發佈） | #63 |
| MCP Apps host | 待 CTO 決定 | 見「待決」第 4 項 |
| Gemini adapter | 已完成 0.8.0 | 只對錄下的 wire 形狀測過，還沒碰過真 API |
| Gemini 真 API 跑一輪 | 之後 | |
| Agent loop：`runAgent` 重複呼叫防護、checkpoint／resume | 已完成（未發佈） | #70 |
| 工程：`engines` 欄位、視覺回歸基準 | 已完成（未發佈） | #70；`pnpm test:visual` |
| 記憶：管理畫面 | 已完成 0.8.0 | 見「記憶」 |
| 記憶：preset、seed、scope、匯出匯入、recall | 已完成 0.9.0 | 見「記憶」 |
| 記憶：預設摘要器、暫時對話、REST store、事實擷取、向量排序、參考過去對話 | 已完成（未發佈） | #61、#62、#66 至 #69；見「記憶」 |
| 真模型跑 app-state、documents 面板 | 之後 | |
| 真機測試 | 之後 | |

---

## 前提：SuperChat 是什麼

- **SuperChat 是一套素材 kit。** 它交付的是可重現、可拆開、可換皮的素材，不是 app，也不是起始專案。規則在下層（core、client、react），素材在上層（ui），而且只負責畫。所以拆掉、搬走或換掉一塊，行為照樣成立。
- **主打兩件事：** Agent Card 的廣度（24 種內建，含 `layout`），以及開發者自定義 Agent Card 的能力。
- **兩套自己維護的 flavor 範本：** B Instrument 和 C Tactile。現行的 Phase 4 外觀只留作參考。其他外觀由使用者用 token 自己建。
- **不做：** 讓模型直接寫 UI 的 DSL、DB／auth／hosting、visual builder、multi-agent 編排（沿用 HANDOFF 的排除；`createSubAgentTool` 只是一層、一次一件事的工具，不算），也不做 `create-superchat` 這類起始專案。原稿也把 plugin system 列在這裡，後來在共用的 `super-protocol` 合約上做了一個（`@supersolutions/super-chat-plugin`），見 [guide/integrations.md](guide/integrations.md)。

## 為什麼是這個順序

原稿寫的時候，kit 主打的兩件事連自己的 showcase 都還沒走通：

- **Composer 被繞過。** Milo 和 SupWallet 自己寫了 `<form><input>`，Counsel 沒有輸入框。
- **自定義卡片被繞過。** SupWallet 的招牌卡片是由頁面 state 驅動的 React 元件，沒有註冊成 card kind。

0.8.0 把這兩件都補上了：三個 experience 各自跑一個真的 `AgentClient`，Milo 和 SupWallet 用 `useComposer`，SupWallet 的提案是註冊的互動卡 `supwallet-action`。v0.4 原本的完成定義是「三個 experience 全部改走 kit 的路，並且在 B、C 兩套 flavor 下都成立」，前半句已經成立，後半句等 4.3。

---

## v0.4：素材 kit 成形

### 4.1 Composer 拆成四層 — 已完成（0.8.0），`.RichInput` 已完成（未發佈）

**已交付（0.8.0）：**

- `useComposer()` 和 primitives：`ComposerRoot`、`ComposerInput`、`ComposerSuggest`、`ComposerClips`、`ComposerQuotes`、`ComposerRejected`、`ComposerAttachments`、`ComposerAttachButton`、`ComposerTokenCount`、`ComposerSend`、`ComposerStop`、`ComposerModelPicker`、`ComposerToggles`，也能寫成 `Composer.Root` 等等。
- `<Composer/>` 就是這組 primitives 的預設排法，markup 完全不變。
- `Thread.tsx` 裡的送出規則（IME 組字中不送出、選單接管方向鍵、Esc、附件去重、送出後重設高度、Stop 按過即停用）全部搬進來。
- 新選項：`value`／`onValueChange` 讓 host 自己持有文字，`quoteBus`／`clipBus` 讀其他 provider 的 bus。
- Milo 和 SupWallet 改用 `useComposer`，Counsel 有能從文件引用的輸入框。
- 文件：[guide/ui.md](guide/ui.md)。

**和原稿不同的地方：**

- `useComposer` 放在 `@supersolutions/super-chat-ui`（`packages/bindings/react-ui/src/composer.tsx`），不是原稿說的 react 套件。
- quote bus 沒有搬到 react，仍在 ui。

**已完成（未發佈，#64）：** `.RichInput`，也就是把 `AgentInput` 那個帶 skill pill 的 contenteditable 編輯器搬成 primitive（`Composer.RichInput`、`ComposerProvider`）。`AgentInput` 改成建在 primitives 上、props 和 markup 不變，標記 deprecated，之後的版本移除。

### 4.2 卡片素材：primitives 加 `defineCard` — 部分已完成（0.8.0），其餘已完成（未發佈）

這是「自定義 Agent Card」定位的主體。

**已交付（0.8.0）：**

- **`defineCardKind(def)`**（core，原稿叫 `defineCard`）：自定義 kind 的 `validate` 也會檢查 `schema` 宣告的型別，順序在 kind 自己的 `validate` 之後，而且以它的錯誤為準。所以 `rows: [null]` 會以可修正的錯誤回給模型，不會流到 renderer。schema 型別就是全部檢查時，可以不寫 `validate`。23 種內建卡都用它定義，`installChatPlugin` 也用它包 plugin 的 kind。
- **缺 renderer 的 dev 警告：** `CardRendererProvider` 在 mount 時對每個沒有 renderer 的已註冊 kind 警告一次，production build 不出聲。
- **`useInteractiveKinds` 讀 registry：** ui 端的互動判斷改從已註冊的定義推導，不再只看 `BUILTIN_CARDS`，補上 `e126100` 留下的缺口。
- **React Native：** `CardRegistryProvider` 和 `CardHost` 接受 `cards`，自定義 kind 的驗證和 `interactive` 跟 web 一致。
- **SupWallet：** 提案是註冊的互動 kind `supwallet-action`，確認會暫停 run，確認後換成收據；重新載入後顯示 expired。

**已完成（未發佈，#65）：**

- **Card primitives**（ui）：`Card.Root`、`Card.Header`（overline 顯示 kind，加上標題）、`Card.Body`、`Card.Actions`、`Card.Caption`、`Card.Provenance`。23 個內建 renderer 改建在這組 primitives 上，這樣內建卡和自定義卡在兩套 flavor 下長得一樣。`Card.Provenance` 是 B 的招牌零件，但做成任何 flavor 都能開的選用零件；tool 名稱和 `callId` 來自 `tool-call`，耗時來自 `tool-result.ms`，token 用 kind 的 `estimateTokens` 估。
- **`defineCardView()`**（ui）：`defineCardView(vendorQuote, VendorQuoteView)` 把 kind 定義和 renderer 綁在一起，`CardRendererProvider` 接受 `cards={[...BUILTIN_CARD_VIEWS, vendorQuoteView]}`。
- **`docs/guide/custom-cards.md`**，以及帶 coding agent 走完定義、註冊、測試的 `defineCard` skill（也就是 4.5 的 skill）。
- `/cards` 新增「Custom」區，示範一張自定義卡在 B、C 下的樣子和串流預覽。B、C 的部分要等 4.3。

**原則不變：** 內建卡 summary 不准出現領域名詞的規則不適用於自定義卡，host 的卡本來就屬於某個領域。

### 4.3 Flavor：結構 CSS 加 B、C 兩個 token pack — 待 CTO 決定

- `styles.css` 只保留結構和 token 宣告。新增 `flavors/instrument.css` 和 `flavors/tactile.css`，兩個檔案只覆寫 token。
- **兩套共用、需要新增的 token：** `--sc-shadow-card`、`--sc-card-border`（C 設 transparent）、`--sc-bubble-user-bg`、`--sc-bubble-user-border`、`--sc-btn-radius`（C 是 999px）、`--sc-font-numeric`（B 用 mono）、`--sc-font-overline`、`--sc-ease-enter`（B 不彈跳，C 輕微回彈）。每個都要有深色模式的值；兩套的深色版畫布上還沒畫。
- **規格文件：** UI-SPEC 新增 Phase 7。Phase 4 的 4.4、4.6、4.7 改寫成「B 沿用、C 分歧」的規則。
- **完成定義：** `playwright.config.ts` 按 flavor 參數化，RWD 套件在 B、C 下都通過，兩套都通過對比檢查。playground 加一個 flavor 切換。
- **卡在：** 「待決」第 1 項（不選 flavor 時長什麼樣）和第 2 項（動效數值）。

### 4.4 用真模型評測 — 之後

在 repo 根目錄新增 `evals/`，預設不進 CI，用各家 API key 跑（現在包含 Gemini）。量這幾件事：

- 卡片選對的比例，涵蓋內建卡和一張自定義卡。這能檢驗自定義卡的 summary 能不能把模型導向它。
- 串流預覽在完成前出現的比例。
- 文件 edit 被拒之後，重試成功的比例。
- app-state 動作的正確率。
- 記憶：模型該記的有沒有記、不該記的有沒有記。
- 從 metering 算出每種卡的 token 成本。

結果輸出成 JSON 和 markdown 表。這一項對應 HANDOFF「What is genuinely open」的第 2 項。

### 4.5 讓 coding agent 會用這套素材 — `AGENTS.md`、`llms.txt` 已完成（0.8.0），skill 已完成（未發佈）

- 根目錄的 `AGENTS.md` 和 `llms.txt` 已在 0.8.0 出貨。
- Claude Code skill（帶 coding agent 走完 `defineCardKind`、`defineCardView`、註冊、測試）隨 4.2 的 Card primitives 一起 merge（#65），在 `skills/define-card/SKILL.md`。

---

## v0.5：卡片會組合，也會自己更新 — 已完成（未發佈）

三項都在 #71，建在 4.2 的 `defineCardView` 和 Card primitives 上。和原稿不同的決定寫在各小節最後。

### 5.1 `layout` kind

```ts
{ kind: "layout", arrange: "stack" | "grid", columns?: 2 | 3, children: CardSpec[] }
```

- **驗證：** 每個 child 都經過 `registry.validate`，內建卡和自定義卡一視同仁。深度最多 2 層，最多 6 個 child。
- **不收互動卡：** 互動卡必須留在頂層、永不收合，也就是 card 規則 2。
- **串流：** 每個 child 獨立用 `partial`，先完成的先畫。
- **其他：** `estimateTokens` 取 children 加總。renderer 用 CSS grid，在 compact tier 收成單欄（container query）。summary 不寫領域名詞。
- **和 surfaces 的分界：** [guide/surfaces.md](guide/surfaces.md) 是 agent 組出來、有狀態、有按鈕的介面；`layout` 只是把幾張卡排在一起的一張卡，沒有自己的狀態。兩者不要合併。

### 5.2 卡片資料綁定 `source`

讓卡片不用 LLM 就能刷新：

- 願意支援的 kind 宣告 `bindable: true`，內建的 table、chart、stats 預設支援。這些卡可以帶 `source: { tool, input?, refresh?: "manual" | { everyMs } }`。
- 新增 `AgentClient.invokeTool(name, input, { origin: "card", cardId })`。它用產生這張卡的那次 run 的 presets 去 `ToolRegistry.resolve`，deny 最後套用，而且只允許 `side: "read"` 的 tool。
- 結果用既有的 `cardId` upsert 更新卡片，不寫進歷史，也不告訴模型。卡片的 provenance 標示「回覆之後已更新」。
- **安全測試：** write 和 confirm 類 tool 拒絕；preset 以外的 tool 拒絕；被 deny 的 tool 拒絕；刷新頻率有上限。
- **實際做法：** 6.1 先 merge，定下 `invokeTool(name, input, opts)`；卡片刷新是它的 `origin: "card"`：只跑 presets 給的 `side: "read"` tool（deny 最後套用，skill 的 `allow` 不算，沒寫 `side` 的 tool 不算 read），每張卡同時只跑一次、一秒最多一次，不寫 `[UI action]` 訊息、不 commit turn、不告訴模型，turn 進行中也能跑。`CardSourceProvider` 沒給 `run` 時就是用它。
- **和原稿不同：** 手動刷新也只准 read tool；授權看 client 當下的 presets，不是產生卡片那次 run 的（run 沒有記錄 presets，現在的答案只會一樣或更嚴）；刷新後的資料存在 UI 的 provider，不 upsert 進對話（重新載入後回到回覆當時的資料）；刷新要 host 用 `CardSourceProvider` 開啟，預設不開。

### 5.3 卡片目錄

- `/cards` 同時展示內建卡和自定義卡。每張附上 spec、B 和 C 兩個版本，以及串流重播。
- 匯出 `CardCatalog` 元件，讓 host 能替自己的自定義卡做文件頁。
- **和原稿不同：** B、C 兩個版本要等 4.3，目錄目前只顯示現行外觀。

---

## v0.6：動作只定義一次，到處都能用 — 已完成（未發佈）

原稿把這個里程碑排在 v0.5 之後，因為 `useAction` 要用 5.2 的 `invokeTool`。實際上和 v0.5 並行，6.1 先 merge（#63），`invokeTool` 的形狀由它定，5.2 沿用並加上 `origin: "card"`。

### 6.1 `defineAction`

```ts
export const requestPurchase = defineAction({
  name: "requestPurchase",
  description: "Send a purchase request to a vendor.",
  input: { type: "object", required: ["vendor", "amount"], properties: { /* … */ } },
  side: "confirm",
  presets: ["executor"],
  run: async (input, ctx) => ({ output: { requestId: "…" } }),
});
```

同一份定義給四個地方用：

- **agent：** `requestPurchase.toTool()` 產生 `ToolDefinition`。
- **UI：** react 新增 `useAction(requestPurchase)`，origin 為 `"ui"`。它和 agent 用同一套 preset 閘門和 confirm 卡。卡片上的按鈕（`CardActions`）可以直接指向一個 action 名稱。
- **HTTP：** server 套件新增 `createActionHandler({ actions, authorize, presets })`，處理 `POST /actions/:name`：先用 schema 驗證，再呼叫 `authorize`。`side: "confirm"` 的 action 回 409 `needs_confirmation`，除非 `authorize` 回傳 `{ confirmed: true }`。
- **CTO 決定（2026-12-16）：** 只要暴露的 action 有任何一個不是 `side: "read"`，`createActionHandler` 和 `createMcpServer` 就必須給 `authorize`，沒給會在建立時丟錯並列出那些 action；全是 read 的可以不給。playground 的 SupWallet 路由用只在開發時有效的 `authorize`（只接受 loopback 的請求）。
- **既有 API：** `AppAction` 和 `createAppActionTools` 改建在 `defineAction` 上，API 不變。

### 6.2 MCP server 匯出

- `createMcpServer({ registry, presets, authorize })`，走 Streamable HTTP。處理 `initialize`、`tools/list`、`tools/call`，wire 型別沿用 `mcp/client.ts`。
- confirm 類 tool 用 MCP elicitation 詢問，也就是 `elicitViaCard` 的反向。卡片結果轉成 `structuredContent` 加一段短文字。
- **測試：** 用自己的 `McpClient` 加 `importMcpTools` 做往返，匯出再匯入後，tool 集合和 preset 閘門要完全一樣。

### 6.3 Playground 證明

把 SupWallet 的動作用 MCP 開放出去，讓 Claude Code 連上來：

- `simulateSupply`（observer）直接執行。
- `buildTx` 必須先經過確認。

### MCP Apps host — 待 CTO 決定

在 Super Chat 裡顯示 MCP server 回傳的 UI（MCP Apps），也就是 6.2 的反方向。它和「不做讓模型直接寫 UI 的 DSL」以及卡片 registry 的「validator 和 renderer 一起註冊」原則有張力：外部 server 帶來的 UI 沒有經過 registry 驗證。見「待決」第 4 項。

---

## 記憶

原稿沒有這一節。記憶 seam（`MemoryStore`、`createMemorySource`、`remember` tool）在原始 handoff 之後就有了，這一節記錄從 0.8.0 開始在它上面加的東西。使用方式見 [guide/context.md](guide/context.md)。

### 已完成

**0.8.0 — 記憶管理畫面：**

- `MemoryStore` 多兩個選用方法：`subscribe(listener)` 讓畫面在任何寫入後重新列出（模型寫的、另一個分頁寫的），`restore(entries)` 帶著原本的 `updatedAt` 放回事實。
- `MemoryPanel` 依新到舊列出事實，可以原地編輯、刪一筆、全部清除，兩種刪除都能復原。`useMemoryManager` 是同樣的東西但沒有 markup，`createMemoryManager`（ui-core）連 React 都不需要。
- 模型記住或忘記一件事時，那一輪的回答旁會出現「已記住」或「已忘記」的提示（`MemoryNotes`），`Thread` 的 `onOpenMemory` 讓提示直接打開 host 的記憶畫面。

**0.9.0 — preset、seed、scope、匯出匯入、recall：**

- `memoryPreset("preferences" | "companion" | "readonly", …)` 回傳 `{ source, tools, toolNames, skills }`，由 host 放進自己的 `ContextBuilder`、`ToolRegistry` 和 `SkillRegistry`。
- `seed`：只寫進從沒寫過的 store，使用者編輯或清除過就不會被蓋回去。`seedMemory` 對任何 store 做同樣的事。
- `scopedMemoryStore`：每個 scope（使用者、workspace、agent）一個 store，可以掛一個唯讀的 `shared` 層。
- `exportMemory`／`importMemory`：格式 `superchat.memory` v1，merge 時保留較新的事實，timestamp 經由 `restore` 保留。
- `createRecallTool`（`recallMemory`，唯讀）、`rankMemoryByQuery`、`createRememberTool` 的 `allowKeys`、`requireApproval` 等選項。
- `MemoryEntry.source` 標出事實的來源（`model`、`user`、`seed`、`shared`），`MemoryPanel` 會顯示。

### 已完成（未發佈）

下面是範圍，API 細節見 CHANGELOG 的 Unreleased 和 [guide/context.md](guide/context.md)。

- **預設摘要器（#66）：** `createModelSummarizer`，compaction 不必再由 host 自己寫 `summarizer`。
- **暫時對話（#68）：** 不讀也不寫記憶的對話，類似無痕模式；`TEMPORARY_CHAT_VAR` 隨 `vars` 傳，參考過去對話和事實擷取都看它。
- **REST memory store（#67）：** 和 REST `ThreadStore` 同一個模式，把記憶放在 host 的伺服器上；server 端有 `createMemoryHandler` 和 SQL 參考實作。
- **事實擷取（#69）：** 對話結束後從對話裡整理出該記的事實，不只靠模型主動呼叫 `remember`。CTO 決定（2026-12-16）：`createMemoryExtractor` 預設 `approval: "queue"`，建議放進「建議記住」等使用者確認；`"auto"`（直接寫入）要明確選用。
- **向量排序（#61）：** `Embedder`、向量索引和 `rankMemoryByEmbedding`，`rankMemoryByQuery` 仍是字面比對的版本。
- **參考過去的對話（#62）：** 每個 thread 一份摘要，加上 context source 和搜尋 tool，暫時對話不收錄。

這些只用 mock 和錄下的形狀測試。記憶擷取和排序的品質，要等 4.4 的真模型評測才量得到。

---

## Agent loop 和工程 — 已完成（未發佈，#70）

範圍如下，細節見 CHANGELOG 的 Unreleased。

- **`runAgent` 重複呼叫防護：** 模型連續用同樣的參數呼叫同一個 tool 時中止，不要一路跑到 `maxSteps`。
- **checkpoint／resume：** run 中途斷掉（重新載入、網路）後能從上一個 step 接著跑。HANDOFF 記的「run 中途重新載入只剩使用者訊息」就是這一項要處理的。
- **`engines` 欄位：** 每個套件宣告支援的 Node 版本（[engineering/improvement-log.md](engineering/improvement-log.md) 記為未決）。
- **視覺回歸基準：** 在 `pnpm test:rwd` 之外加截圖比對，讓外觀的改變被看見。HANDOFF 說過 RWD 檢查是底線，不等於設計審查；這一項也不取代人工看過。

---

## 之後：需要真模型、真機或人眼

這些 CI 跑不了，也不能用 mock 取代：

- **Gemini 真 API 跑一輪：** 在 Gemini 4 上跑一個帶平行 tool call 的 turn，確認第一個 function call 上的 `thoughtSignature` 在下一個請求帶回去後被接受；也確認 structured output 的欄位名稱。細節見 HANDOFF「What is genuinely open」第 1 項。
- **真模型跑 app-state 和 documents 面板：** 看模型會不會自己決定呼叫 board 動作和文件 tool，以及 outline 夠不夠當地圖（HANDOFF 第 2 項）。
- **評測：** 4.4。
- **真機測試：** iOS 原生選取和 quote 操作打架是已知的高風險項目（HANDOFF 第 3 項）。
- **B、C 的深色模式：** 等 4.3。

每個版本收尾時更新 HANDOFF 和這份文件。

---

## 依賴與平行

| 項目 | 狀態 | 依賴 | 主要碰的檔案 |
| --- | --- | --- | --- |
| 4.1 `.RichInput` | 已完成（未發佈） | — | `react-ui/src/composer.tsx`、`AgentInput` |
| 4.2 Card primitives、`defineCardView` | 已完成（未發佈） | 4.3 的 token 最好先定，但不擋 | `react-ui/src/cards/*`、`react-ui/src/renderer-registry.tsx` |
| 4.3 Flavor | 待 CTO 決定 | 待決 1、2 | `react-ui/src/styles.css`、`flavors/*`、`UI-SPEC.md`、`playwright.config.ts` |
| 4.4 評測 | 之後 | 4.2 的自定義卡 | `evals/*` |
| 4.5 skill | 已完成（未發佈） | 4.2 的 API 定案 | skill |
| 5.1 layout | 已完成（未發佈） | 4.2 | `core/src/cards/builtin.ts`、`react-ui/src/cards/Layout.tsx` |
| 5.2 source | 已完成（未發佈） | 4.2；`invokeTool` 的 `origin: "card"` | `client`、`core/src/tools/registry.ts` |
| 5.3 卡片目錄 | 已完成（未發佈） | 4.2、4.3 | playground `/cards`、`react-ui/src/CardCatalog.tsx` |
| 6.1 `defineAction` | 已完成（未發佈） | — | `core/src/actions/*`、`react`、server、`app-state/*` |
| 6.2 MCP server | 已完成（未發佈） | 6.1 | `server/src/mcp-server.ts`、`server/src/actions.ts` |
| 6.3 SupWallet MCP 示範 | 已完成（未發佈） | 6.2 | playground |
| 記憶（0.9.0 之後各項） | 已完成（未發佈） | — | `core/src/memory/*`、`client`、`react-ui` 記憶元件 |
| Agent loop | 已完成（未發佈） | — | `core/src/runtime/*` |

## 待決

1. **只 import `styles.css`、不選 flavor 時要長什麼樣？** 選項有三：預設套 B、預設套 C、只有結構（強制 import 一套 flavor）。這也決定 getting-started 怎麼寫。擋住 4.3。
2. **動效：** B 維持不彈跳、C 用輕微回彈的具體數值，等畫布第三排討論完再定。擋住 4.3。
3. **素材要不要也用「複製原始碼」的方式發佈？** 做法類似 shadcn 的 registry：開發者把卡片 renderer 或 composer primitives 拷進自己的 repo 再改。這和「可重現素材」很契合，但會改變 `@supersolutions/super-chat-ui` 的發佈方式。Card primitives 做完之後再決定比較有根據。
4. **要不要當 MCP Apps host？** 也就是讓 MCP server 帶來的 UI 顯示在對話裡。好處是能接上外部生態；代價是那些 UI 不經過卡片 registry 的驗證，和「validator 和 renderer 一起註冊」以及「不讓模型直接寫 UI」兩條原則衝突。若要做，需要先決定沙箱方式和它跟卡片的關係。
