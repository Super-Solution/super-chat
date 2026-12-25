// Wrappers that change what a provider is sent, and nothing else about it.

import type { Message } from "../content/types.js";
import { fitToMessageLimit, lastUserMessage, wireMessageCount } from "../context/message-limit.js";
import { stubOldToolResults, type StubOptions } from "../context/stub.js";
import type { CallOptions, GenerateResult, NormalizedRequest, Provider, StreamEvent } from "./types.js";

/**
 * A provider that passes every request through `change` first (`generate`, `stream` and `startJob`). Everything else
 * about it, its id, capabilities, transport and file methods, is the provider's own. Return the same request to leave
 * it as it is.
 */
export function mapProviderRequest(provider: Provider, change: (request: NormalizedRequest) => NormalizedRequest): Provider {
  const wrap = (name: "generate" | "stream" | "startJob") => {
    const original = provider[name] as ((request: NormalizedRequest, ...rest: unknown[]) => unknown) | undefined;
    return original ? { value: (request: NormalizedRequest, ...rest: unknown[]) => original.call(provider, change(request), ...rest), enumerable: true } : undefined;
  };
  const own: PropertyDescriptorMap = {};
  for (const name of ["generate", "stream", "startJob"] as const) {
    const d = wrap(name);
    if (d) own[name] = d;
  }
  return Object.create(provider, own) as Provider;
}

export type ProviderInterceptors = {
  /** Replaces `stream`. `next` is the provider's own `stream`; call it (or not) and return the events the caller should see. */
  stream?: (next: Provider["stream"], request: NormalizedRequest, options?: CallOptions) => AsyncIterable<StreamEvent>;
  /** Replaces `generate`. `next` is the provider's own. */
  generate?: (next: Provider["generate"], request: NormalizedRequest, options?: CallOptions) => Promise<GenerateResult>;
};

/**
 * The one primitive the wrappers that act on a model call's events or result are built from (`withIdleTimeout`,
 * `withUsageMeter`, `withAnonymousCallIds`). A provider whose `stream` and `generate` go through `interceptors`;
 * everything else about it is the provider's own. Wrappers nest, so each does one thing and they compose.
 */
export function wrapProvider(provider: Provider, interceptors: ProviderInterceptors): Provider {
  const own: PropertyDescriptorMap = {};
  const { stream, generate } = interceptors;
  if (stream) own.stream = { value: (request: NormalizedRequest, options?: CallOptions) => stream(provider.stream.bind(provider), request, options), enumerable: true };
  if (generate) own.generate = { value: (request: NormalizedRequest, options?: CallOptions) => generate(provider.generate.bind(provider), request, options), enumerable: true };
  return Object.create(provider, own) as Provider;
}

export type MessageLimitOptions = {
  /** The most messages one request may hold, system message included. */
  maxMessages: number;
  /** Counts one message on the wire. Default `wireMessageCount`: one per message with content, plus one per tool result. */
  count?: (m: Message) => number;
  /** Room kept free for what the adapter adds beyond the messages. Default 0. */
  margin?: number;
  /** Keep the last message the person wrote wherever the cut falls. Default true. */
  pinQuestion?: boolean;
};

/**
 * A provider that never sends more than `maxMessages` messages: the oldest are left out, the person's last message
 * stays (`pinQuestion`), and a tool answer never starts what is kept without the step that asked for it. A request
 * that already fits is passed as it is.
 */
export function withMessageLimit(provider: Provider, options: MessageLimitOptions): Provider {
  const max = options.maxMessages;
  if (typeof max !== "number" || !Number.isInteger(max) || max < 1) throw new RangeError(`maxMessages must be a whole number of at least 1, not ${String(max)}.`);
  const count = options.count ?? wireMessageCount;
  return mapProviderRequest(provider, (request) => {
    const room = Math.max(1, max - (request.system ? 1 : 0) - Math.max(0, options.margin ?? 0));
    const keep = options.pinQuestion === false ? undefined : lastUserMessage(request.messages);
    const messages = fitToMessageLimit(request.messages, room, { count, ...(keep ? { keep } : {}) });
    return messages === request.messages ? request : { ...request, messages: [...messages] };
  });
}

/** A provider that stubs old, big tool results before each request (see `stubOldToolResults`). */
export function withToolResultStubs(provider: Provider, options: StubOptions = {}): Provider {
  return mapProviderRequest(provider, (request) => {
    const messages = stubOldToolResults(request.messages, options);
    return messages === request.messages ? request : { ...request, messages: [...messages] };
  });
}
