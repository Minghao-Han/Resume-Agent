import type { AgentEvent, EventSubscriber } from "./events";

export function consoleSubscriber(log: (line: string) => void): EventSubscriber {
  return {
    name: "console",
    handle(event: AgentEvent) {
      const task = event.taskIndex === undefined ? "-" : String(event.taskIndex);
      const data = JSON.stringify(event.data).slice(0, 200);
      log(`[${event.runId} #${event.seq}] ${event.type} task=${task} ${data}`);
    },
  };
}

export function jsonlSubscriber(
  dir: string,
  appendFile: (path: string, line: string) => Promise<void>,
): EventSubscriber {
  return {
    name: "jsonl",
    async handle(event: AgentEvent) {
      await appendFile(`${dir}/${event.runId}.jsonl`, `${JSON.stringify(event)}\n`);
    },
  };
}
