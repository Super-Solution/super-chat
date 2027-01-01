import { layoutTurn, type Card, type CardAction, type ContentPart, type RunState, type ToolCallStatus, type ToolLoadingHint } from "@supersolutions/super-harness-core";

type Call = Extract<ContentPart, { type: "tool-call" }>;
export type ToolResult = Extract<ContentPart, { type: "tool-result" }>;
export type ToolStatus = ToolCallStatus | "interrupted";
type LiveTools = Pick<RunState, "pendingTools" | "partialTools" | "pendingCard">;

export type FlowItem =
  | { type: "text"; key: string; text: string }
  | { type: "card"; key: string; card: Card }
  | {
      type: "output";
      key: string;
      callId: string;
      name: string;
      status: ToolStatus;
      cards: readonly Card[];
      preview?: Card["spec"];
      loading?: ToolLoadingHint;
      result?: ToolResult;
    };

export function savedCards(parts: readonly ContentPart[]): Card[] {
  return parts.flatMap((part) => {
    if (part.type !== "artifact" || !part.kind.startsWith("card:")) return [];
    const { id, callId, action, placement, data } = part;
    const valid = typeof data === "object" && data !== null && "kind" in data && data.kind === part.kind.slice(5);
    return [{
      id, callId, placement, action: action as CardAction | undefined,
      expired: valid && "expired" in data && data.expired === true,
      spec: valid ? data as Card["spec"] : { kind: "", title: part.title },
    }];
  });
}

function isOpen(status: ToolCallStatus): boolean {
  return status === "pending" || status === "running" || status === "awaiting-approval";
}

/** Preserve the core's text/card order and give every known tool its callId slot. */
export function turnFlow(parts: readonly ContentPart[], cards: readonly Card[], live?: LiveTools): FlowItem[] {
  const calls = new Map<string, Call>();
  const results = new Map<string, ToolResult>();
  for (const part of parts) {
    if (part.type === "tool-call") calls.set(part.callId, part);
    if (part.type === "tool-result") results.set(part.callId, part);
  }

  const timeline: ContentPart[] = [];
  const placed = new Map<string, Call>();
  const putCall = (call: Call) => {
    if (placed.has(call.callId)) return;
    placed.set(call.callId, call);
    timeline.push(call);
  };
  const putSynthetic = (callId: string, name: string, status: ToolCallStatus) => {
    putCall({ type: "tool-call", callId, name, status, input: undefined });
  };

  for (const part of parts) {
    if (part.type === "tool-call") putCall(part);
    else if (part.type === "tool-result" && !calls.has(part.callId)) putSynthetic(part.callId, part.name, "done");
    else timeline.push(part);
  }

  // Input deltas can precede the corresponding normalized tool-call part.
  // Once the real part appears, it replaces this slot with the same key.
  for (const { callId, name } of Object.values(live?.pendingTools ?? {})) putSynthetic(callId, name, "running");
  for (const { callId, name } of Object.values(live?.partialTools ?? {})) putSynthetic(callId, name, "pending");

  const pending = live?.pendingCard;
  const current = new Map(cards.map((card) => [card.id, card]));
  if (pending && !current.has(pending.id)) current.set(pending.id, pending);
  return layoutTurn(timeline, [...current.values()], { keepEmptyOutputs: true }).map((segment) => {
    if (segment.type !== "output") return segment;
    const { callId } = segment;
    const call = calls.get(callId) ?? placed.get(callId)!;
    const result = results.get(callId);
    const status: ToolStatus = result
      ? result.failure === "denied" ? "denied" : result.failure ? "error" : "done"
      : pending?.callId === callId ? "awaiting-approval"
      : !live && isOpen(call.status) ? "interrupted"
      : call.status;
    const preview = !result && !segment.cards.length ? live?.partialTools?.[callId]?.partialCard : undefined;
    const loading = live?.pendingTools[callId]?.loading ?? live?.partialTools?.[callId]?.loading;
    return { ...segment, name: call.name, status, result, preview, loading };
  });
}
