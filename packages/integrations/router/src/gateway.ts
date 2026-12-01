import {
  GatewayError,
  parseSSE,
  type InferenceGateway,
  type InferenceRequest,
  type InferenceResult,
  type StreamEvent,
} from "@supersolutions/super-protocol";

export type SuperRouterGatewayConfig = {
  /** Origin of the Super Router server, e.g. "https://router.example.com". */
  baseUrl: string;
  /** A Super Router API key. Keep it server-side; the browser should use a proxy. */
  apiKey: string;
  fetch?: typeof fetch;
};

const body = (request: InferenceRequest, stream: boolean) => {
  return JSON.stringify({
    service: request.service,
    ...(request.service_version ? { service_version: request.service_version } : {}),
    customer_id: request.customer_id,
    input: {
      messages: request.messages,
      ...(request.tools?.length ? { tools: request.tools } : {}),
      ...(request.tools?.length && request.tool_choice !== undefined ? { tool_choice: request.tool_choice } : {}),
    },
    limits: {
      max_output_tokens: request.max_output_tokens ?? 1024,
      ...(request.timeout_ms ? { timeout_ms: request.timeout_ms } : {}),
    },
    stream,
  });
};

/** An `InferenceGateway` over the Super Router HTTP API (`POST /v1/inferences`). */
export function createSuperRouterGateway(config: SuperRouterGatewayConfig): InferenceGateway {
  const base = config.baseUrl.replace(/\/+$/, "");
  const doFetch = config.fetch ?? fetch;

  async function send(path: string, init: RequestInit, idempotencyKey?: string): Promise<Response> {
    let response: Response;
    try {
      response = await doFetch(base + path, {
        ...init,
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        },
      });
    } catch (error) {
      if ((error as { name?: string })?.name === "AbortError") throw error;
      throw new GatewayError("network_error");
    }
    // A repeated idempotency key answers 303 with the original request's location.
    if (response.status === 303 || (response.status >= 300 && response.status < 400)) return response;
    if (!response.ok) {
      let code = "http_error";
      let requestId: string | undefined;
      try {
        const parsed = (await response.json()) as { error?: { code?: string; request_id?: string } };
        if (typeof parsed.error?.code === "string") code = parsed.error.code;
        if (typeof parsed.error?.request_id === "string") requestId = parsed.error.request_id;
      } catch {
        /* non-JSON error body */
      }
      throw new GatewayError(code, response.status, requestId);
    }
    return response;
  }

  /**
   * A success body that is not JSON (a proxy's HTML page, a cut-off reply) or not an object (`null`, a string, a list)
   * is a gateway error, not a bare SyntaxError or a TypeError on the first field read.
   */
  const jsonOf = async (response: Response): Promise<InferenceResult> => {
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new GatewayError("bad_response", response.status);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new GatewayError("bad_response", response.status);
    return parsed as InferenceResult;
  };

  const requestIdFrom = (response: Response) => (response.headers.get("location") ?? "").split("/").pop() ?? "";

  return {
    async infer(request, idempotencyKey) {
      const response = await send("/v1/inferences", { method: "POST", body: body(request, false) }, idempotencyKey);
      if (response.status >= 300 && response.status < 400) {
        const id = requestIdFrom(response);
        if (!id) throw new GatewayError("bad_redirect", response.status);
        return jsonOf(await send("/v1/requests/" + encodeURIComponent(id), { method: "GET" }));
      }
      return jsonOf(response);
    },

    async *stream(request, idempotencyKey, signal) {
      const response = await send("/v1/inferences", { method: "POST", body: body(request, true), ...(signal ? { signal } : {}) }, idempotencyKey);
      if (response.status >= 300 && response.status < 400) {
        yield { type: "request.replayed", request_id: requestIdFrom(response), sequence: 0 } satisfies StreamEvent;
        return;
      }
      if (!response.body) throw new GatewayError("empty_stream");
      for await (const frame of parseSSE(response.body)) {
        let data: unknown;
        try {
          data = JSON.parse(frame.data);
        } catch {
          throw new GatewayError("bad_response", response.status);
        }
        // A frame that is not an object (`null`, a string: spread would turn it into indexed characters) is not an event.
        if (typeof data !== "object" || data === null || Array.isArray(data)) throw new GatewayError("bad_response", response.status);
        yield { type: frame.event, ...data } as StreamEvent;
      }
    },
  };
}
