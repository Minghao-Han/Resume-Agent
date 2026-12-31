import type { LlmClient } from "@/lib/framework";

/**
 * Development aid: records the normalized request and reply for every model call
 * as one JSON line, so the exact prompts can be read afterwards. The file holds the user's
 * resume data and the JD; it never holds the API key, which is not part of a request.
 */
export function withLlmLog(
  inner: LlmClient,
  path: string,
  appendFile: (path: string, line: string) => Promise<void>,
): LlmClient {
  let seq = 0;
  const write = async (entry: Record<string, unknown>) => {
    try {
      await appendFile(path, `${JSON.stringify(entry)}\n`);
    } catch {
      // A log that cannot be written must never fail the run.
    }
  };
  function wrap(client: LlmClient): LlmClient {
    const openSession = client.openSession?.bind(client);
    return {
      openSession: openSession ? () => {
        const session = openSession();
        return { client: wrap(session.client), close: () => session.close() };
      } : undefined,
      async complete(request) {
        const entry = { seq: ++seq, at: new Date().toISOString(), ...request };
        try {
          const response = await client.complete(request);
          await write({ ...entry, response });
          return response;
        } catch (err) {
          await write({ ...entry, error: err instanceof Error ? err.message : String(err) });
          throw err;
        }
      },
    };
  }
  return wrap(inner);
}
