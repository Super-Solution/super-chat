// @supersolutions/super-chat-core — public surface.

// content
export * from "./content/types.js";
export * from "./content/parts.js";
export { pathTo, childrenOf, siblingsOf, latestLeaf, linkLinear } from "./content/branching.js";
export { splitBlocks, type MarkdownBlock, type MarkdownBlockKind } from "./content/blocks.js";
export { layoutTurn, hasTurnOrder, type TurnSegment, type TurnLayoutOptions } from "./content/turn-layout.js";
export {
  formatQuotes,
  withQuotes,
  quotesOf,
  quoteDrift,
  checkQuoteDrift,
  QUOTES_METADATA_KEY,
  type DocumentQuoteRef,
  type QuoteDrift,
} from "./content/quotes.js";
export {
  formatClips,
  withClips,
  stripClips,
  clipsOf,
  clipPreview,
  CLIPS_METADATA_KEY,
  MAX_CLIP_CHARS,
  type ContextClip,
  type ExcerptClip,
  type AnnotationClip,
  type AnnotationMark,
} from "./content/clips.js";

// errors
export { AgentError, isAgentError, toAgentError, kindFromStatus, type AgentErrorKind } from "./errors.js";

// transport
export type { Transport, TransportRequest, RetryPolicy, MultipartBody } from "./transport/types.js";
export { DEFAULT_RETRY, isMultipartBody } from "./transport/types.js";
export { bytesToBase64, base64ToBytes } from "./transport/binary.js";
export { createDirectTransport, buildUrl, type DirectTransportConfig } from "./transport/direct.js";
export { createProxyTransport, type ProxyTransportConfig, type ProxyEnvelope, type SerializedMultipartBody } from "./transport/proxy.js";
export { withRetry, backoffDelay, errorFromResponse, parseRetryAfter } from "./transport/retry.js";
export { parseSSE, parseSSEJson, SSEDecoder, type SSEMessage } from "./transport/sse.js";

// providers
export type {
  Provider,
  ProviderCapabilities,
  NormalizedRequest,
  GenerateResult,
  StreamEvent,
  JobHandle,
  JobSnapshot,
  JobStatus,
  ToolSpec,
  ToolChoice,
  ModelInfo,
  JSONSchema,
  ResponseFormat,
  ReasoningOptions,
  CallOptions,
  FileUploadRequest,
  ProviderFileRef,
} from "./providers/types.js";
export {
  OPENAI_OFFICIAL_PROFILE,
  ANTHROPIC_OFFICIAL_PROFILE,
  GEMINI_OFFICIAL_PROFILE,
  createOpenAICompatibleProfile,
  normalizeProviderProfile,
  createProviderFromProfile,
  createDirectTransportForProfile,
  type ProviderProtocol,
  type ProviderProfile,
  type ProfileDirectTransportConfig,
} from "./providers/profile.js";

// media generation — parallel to chat providers because the wire APIs, job
// lifecycle and persisted outputs are materially different from a chat turn.
export * from "./media/index.js";

// tokens
export { estimateTokens, estimateJsonTokens, createTokenCounter, MESSAGE_OVERHEAD_TOKENS, type TokenCounter, type TokenCounterOptions } from "./tokens/estimate.js";
export { createBudget, packByPriority, countMessageTokens, countMessagesTokens, totalAllocated, type TokenBudget, type BudgetShares } from "./tokens/budget.js";

// skills
export * from "./skills/types.js";
export { SkillRegistry, renderSkill, type SkillRegistryOptions, type SkillMatcher } from "./skills/registry.js";
export { matchSkills, scoreSkill, tokenize } from "./skills/match.js";

// context
export * from "./context/types.js";
export { ContextBuilder, type ContextBuilderOptions } from "./context/builder.js";
export { compactHistory, trimHistory, safeCutIndex, buildSummaryPrompt, type CompactionResult, type Summarizer } from "./context/compaction.js";
export {
  stubOldToolResults,
  isToolResultStub,
  DEFAULT_STUB_KEEP_STEPS,
  DEFAULT_STUB_MIN_CHARS,
  DEFAULT_STUB_HEAD_CHARS,
  type StubOptions,
  type ToolResultStub,
} from "./context/stub.js";
export { fitToMessageLimit, wireMessageCount, lastUserMessage, type FitToMessageLimitOptions } from "./context/message-limit.js";
export { mapProviderRequest, wrapProvider, withMessageLimit, withToolResultStubs, type MessageLimitOptions, type ProviderInterceptors } from "./providers/wrap.js";
export { withIdleTimeout, type IdleInfo, type IdleTimeoutOptions } from "./providers/idle.js";
export { createCallIdAnonymizer, withAnonymousCallIds, type CallIdAnonymizer, type CallIdAnonymizerOptions } from "./providers/call-id.js";
export {
  createModelSummarizer,
  buildRollingSummaryPrompt,
  summaryTranscriptLine,
  DEFAULT_SUMMARY_INSTRUCTIONS,
  type ModelSummarizer,
  type ModelSummarizerOptions,
  type SummaryInfo,
} from "./context/summarizer.js";

// documents
export * from "./documents/index.js";

// cards
export * from "./cards/types.js";
export { stripCardPayload } from "./cards/types.js";
export { CardRegistry, makeCard, check, defineCardKind, type CardKindDefinition, type CardKindInput, type CardValidation, type CardValidationContext } from "./cards/registry.js";
export { layoutCard, LAYOUT_LIMITS } from "./cards/layout.js";
export {
  CARD_SOURCE_LIMITS,
  cardSourceSchema,
  getCardSource,
  authorizeCardSource,
  createCardSourceRunner,
  applyCardSourceOutput,
  bindableFields,
  type CardSource,
  type CardRefresh,
  type CardSourceInvocation,
  type CardSourceRunner,
  type CardSourceRunnerOptions,
  type CardSourceAuthorization,
  type CardSourceApplied,
} from "./cards/source.js";
export * from "./cards/card-ref.js";
export { checkCitations, type CitationCheck, type CheckCitationsOptions, type CitedSource } from "./cards/citation-check.js";
export {
  BUILTIN_CARDS,
  tableCard,
  statsCard,
  chartCard,
  timelineCard,
  keyValueCard,
  progressCard,
  mediaCard,
  markdownCard,
  documentCard,
  editReviewCard,
  emailCard,
  codeCard,
  diffCard,
  comparisonCard,
  checklistCard,
  calloutCard,
  citationsCard,
  funnelCard,
  gaugeCard,
  treeCard,
  choiceCard,
  formCard,
  confirmCard,
} from "./cards/builtin.js";

// surfaces
export * from "./surfaces/index.js";

// tools
export * from "./tools/types.js";
export { approvalCard, humanizeFieldName } from "./tools/approval.js";
export { normalizeFeedback, FEEDBACK_NOTE_LIMIT, type FeedbackDetail, type FeedbackReason, type FeedbackVerdict } from "./feedback.js";
export { createEgressGuard, withEgressGuard, egressRules, foldFullWidth, type EgressGuard, type EgressGuardOptions, type EgressMatch, type EgressRule, type EgressRemoval, type EgressRefusalReason, type EgressResult, type EgressEvent, type EgressToolOptions } from "./tools/egress.js";
export { ToolRegistry } from "./tools/registry.js";
export { repairToolArguments, normalizeToolName, type RepairResult } from "./tools/repair.js";
export { PartialJsonParser, parsePartialJson } from "./tools/partial-json.js";
export { createSubAgentTool, type SubAgentConfig, type SubAgentOptions } from "./tools/sub-agent.js";
export { createVisualizeTool, createLoadSkillTool, createUpdateCardTool, createBuiltinTools, type VisualizeToolOptions, type VisualizePlacement } from "./tools/builtin.js";

// runtime
export * from "./runtime/events.js";
export * from "./runtime/metering.js";
export { runAgent, type RunConfig } from "./runtime/run.js";
export { FINISH_NUDGE_MARK, DEFAULT_MAX_FINISH_NUDGES, isFinishNudge, type BeforeFinish, type BeforeFinishContext, type BeforeFinishDecision } from "./runtime/finish-hook.js";
export { executeToolCall, executeToolCalls, compactError, USER_DECLINED, type ToolCallRequest, type ToolCallOutcome, type ExecuteToolOptions } from "./runtime/execute-tools.js";
export * from "./runtime/stop.js";
export { createRunMeter, withUsageMeter, wrapUpTools, usageTokens, DEFAULT_WRAP_UP_NOTE, DEFAULT_FINISHING_NOTE, type MeterSnapshot, type RunMeter, type RunMeterOptions, type WrapUpOptions } from "./runtime/run-meter.js";
export { canonicalJson, repeatMessage, type AgentLoopState, type CheckpointResult, type RepeatGuardOptions, type RunCheckpoint } from "./runtime/checkpoint.js";
export { createMemoryJobStore, createLocalJobStore, resumeJobs, reap, isTerminal, awaitJob, type JobStore, type StoredJob, type ResumeResult } from "./runtime/jobs.js";
export { createMemoryFileStore, createLocalFileStore, type FileStore, type StoredFile } from "./runtime/files.js";
export {
  createMemoryThreadStore,
  createLocalThreadStore,
  createRestThreadStore,
  threadSnapshot,
  updateThreadMeta,
  applyMetaPatch,
  THREAD_SCHEMA_VERSION,
  type ThreadStore,
  type StoredThread,
  type ThreadMeta,
  type ThreadMetaPatch,
  type RestThreadStoreConfig,
} from "./runtime/threads.js";
export * from "./runtime/thread-list.js";

// memory, retrieval & app-state seams
export * from "./memory/index.js";
export * from "./retrieval/index.js";
export * from "./app-state/index.js";

// mcp
export * from "./mcp/index.js";

// actions: defined once, used by the agent, the UI, HTTP and MCP
export * from "./actions/index.js";

// providers — the OpenAI adapter is also available at "@supersolutions/super-chat-core/openai"
// for hosts that want to keep it out of a bundle that never calls OpenAI.
export { createOpenAIProvider, type OpenAIProviderConfig, type OpenAIDialect } from "./providers/openai/adapter.js";
export { createAnthropicProvider, type AnthropicProviderConfig } from "./providers/anthropic/adapter.js";
export { createGeminiProvider, type GeminiProviderConfig } from "./providers/gemini/adapter.js";
// The request builders are exported deliberately: they are pure functions, and
// being able to assert on the exact bytes a dialect produces is the difference
// between "we craft requests correctly" as a claim and as something you can test.
export { buildResponsesRequest, buildChatRequest } from "./providers/openai/map-in.js";
export { buildAnthropicRequest } from "./providers/anthropic/map-in.js";
export { buildGeminiRequest } from "./providers/gemini/map-in.js";
