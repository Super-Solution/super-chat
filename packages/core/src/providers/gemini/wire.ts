// Gemini API (generativelanguage v1beta) wire types — only the fields this
// adapter reads or writes. Loosely typed on the way in: a compatible server may
// leave out anything, so map-out reads every field defensively.

export type GeminiBlob = { mimeType: string; data: string };
export type GeminiFileData = { fileUri: string; mimeType?: string };

export type GeminiFunctionCall = { name: string; args?: Record<string, unknown>; id?: string };
export type GeminiFunctionResponse = { name: string; response: Record<string, unknown>; id?: string };

export type GeminiPart = {
  text?: string;
  /** Marks a part as a thought summary rather than answer text. */
  thought?: boolean;
  /** Opaque replay token. Required back on `functionCall` parts by thinking models. */
  thoughtSignature?: string;
  inlineData?: GeminiBlob;
  fileData?: GeminiFileData;
  functionCall?: GeminiFunctionCall;
  functionResponse?: GeminiFunctionResponse;
  executableCode?: { language?: string; code?: string };
  codeExecutionResult?: { outcome?: string; output?: string };
};

export type GeminiContent = { role: "user" | "model"; parts: GeminiPart[] };

export type GeminiFunctionDeclaration = {
  name: string;
  description?: string;
  /** Full JSON Schema — avoids converting to the OpenAPI subset `parameters` takes. */
  parametersJsonSchema?: Record<string, unknown>;
};

export type GeminiTool = { functionDeclarations: GeminiFunctionDeclaration[] } | Record<string, unknown>;

export type GeminiToolConfig = {
  functionCallingConfig: { mode: "AUTO" | "ANY" | "NONE"; allowedFunctionNames?: string[] };
};

export type GeminiThinkingConfig = {
  includeThoughts?: boolean;
  /** Gemini 3 and later; required on Gemini 4. Not every model takes every level. */
  thinkingLevel?: "minimal" | "low" | "medium" | "high" | "xhigh";
  /** Gemini 2.x only. Deprecated on 3 and 4; sent with thinkingLevel it is a 400. */
  thinkingBudget?: number;
};

export type GeminiGenerationConfig = {
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
  stopSequences?: string[];
  responseMimeType?: string;
  responseJsonSchema?: Record<string, unknown>;
  thinkingConfig?: GeminiThinkingConfig;
  [k: string]: unknown;
};

export type GeminiRequest = {
  contents: GeminiContent[];
  systemInstruction?: { parts: { text: string }[] };
  tools?: GeminiTool[];
  toolConfig?: GeminiToolConfig;
  generationConfig?: GeminiGenerationConfig;
  [k: string]: unknown;
};

export type GeminiFinishReason =
  | "STOP"
  | "MAX_TOKENS"
  | "SAFETY"
  | "RECITATION"
  | "LANGUAGE"
  | "BLOCKLIST"
  | "PROHIBITED_CONTENT"
  | "SPII"
  | "IMAGE_SAFETY"
  | "MALFORMED_FUNCTION_CALL"
  | "UNEXPECTED_TOOL_CALL"
  | "OTHER"
  | (string & {});

export type GeminiCandidate = {
  content?: { role?: string; parts?: GeminiPart[] };
  finishReason?: GeminiFinishReason;
  groundingMetadata?: Record<string, unknown>;
};

export type GeminiUsage = {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  thoughtsTokenCount?: number;
  cachedContentTokenCount?: number;
  totalTokenCount?: number;
};

export type GeminiResponse = {
  candidates?: GeminiCandidate[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: GeminiUsage;
  modelVersion?: string;
  responseId?: string;
  error?: { message?: string; status?: string; code?: number };
};
