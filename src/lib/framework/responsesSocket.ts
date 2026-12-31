import type OpenAI from "openai";
import type { Response, ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses";
import type { ResponsesWebSocketSession } from "openai/lib/responses/responses-websocket-session";
import type { ResponsesWS } from "openai/resources/responses/ws";

export function openResponsesSocket(client: OpenAI) {
  let socket: ResponsesWS | undefined;
  let session: ResponsesWebSocketSession | undefined;
  let lane: ReturnType<ResponsesWebSocketSession["lane"]> | undefined;
  const abort = new AbortController();

  return {
    async create(body: ResponseCreateParamsNonStreaming): Promise<Response> {
      if (!session) {
        const [{ ResponsesWS }, { ResponsesWebSocketSession }] = await Promise.all([
          import("openai/resources/responses/ws"),
          import("openai/lib/responses/responses-websocket-session"),
        ]);
        abort.signal.throwIfAborted();
        socket = new ResponsesWS(client, { handshakeTimeout: 10_000 });
        session = new ResponsesWebSocketSession(socket, {
          maxLanes: 1, maxBufferedEvents: 4096, maxBufferedBytes: 8 * 1024 * 1024,
        });
      }
      // Keep one lane for this task; a new task gets a fresh socket.
      lane ??= session.lane();
      const { model, input, store, include, tools, tool_choice, previous_response_id } = body;
      lane.create({ model, input, store, include, tools, tool_choice, previous_response_id });
      return lane.finalResponse({ signal: AbortSignal.any([abort.signal, AbortSignal.timeout(120_000)]) });
    },
    close() {
      if (abort.signal.aborted) return;
      abort.abort();
      session?.close();
      socket?.close();
    },
  };
}
