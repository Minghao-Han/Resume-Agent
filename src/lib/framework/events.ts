export type AgentEventType =
  | "RUN_STARTED" | "PLAN_READY" | "SKILLS_RESOLVED" | "TASK_STARTED" | "AGENT_THINKING"
  | "TOOL_INVOKED" | "TOOL_OBSERVATION" | "TASK_COMPLETED" | "RUN_COMPLETED";

export type AgentEventInput = {
  type: AgentEventType;
  runId: string;
  taskIndex?: number;
  data: Record<string, unknown>;
};

export type AgentEvent = AgentEventInput & { seq: number; ts: string };

export interface EventSubscriber {
  name: string;
  handle(event: AgentEvent): void | Promise<void>;
}

/** Only high-volume, non-essential events may be dropped when a queue is full. */
export function isDroppable(type: AgentEventType): boolean {
  return type === "AGENT_THINKING";
}

type Channel = {
  subscriber: EventSubscriber;
  queue: AgentEvent[];
  running: boolean;
  dropped: number;
  idleWaiters: Array<() => void>;
};

export class EventBus {
  private readonly capacity: number;
  private readonly now: () => Date;
  private readonly warn: (message: string) => void;
  private readonly channels = new Set<Channel>();
  private readonly seqByRun = new Map<string, number>();
  private readonly droppedByName = new Map<string, number>();

  constructor(opts: { capacity: number; now?: () => Date; warn?: (message: string) => void }) {
    this.capacity = opts.capacity;
    this.now = opts.now ?? (() => new Date());
    this.warn = opts.warn ?? ((message) => console.warn(message));
  }

  subscribe(subscriber: EventSubscriber): () => void {
    const channel: Channel = { subscriber, queue: [], running: false, dropped: 0, idleWaiters: [] };
    this.channels.add(channel);
    return () => {
      this.channels.delete(channel);
      channel.queue.length = 0;
      this.notifyIdle(channel);
    };
  }

  publish(input: AgentEventInput): void {
    try {
      const seq = (this.seqByRun.get(input.runId) ?? 0) + 1;
      this.seqByRun.set(input.runId, seq);
      const event: AgentEvent = { ...input, seq, ts: this.now().toISOString() };
      for (const channel of this.channels) this.enqueue(channel, event);
    } catch (err) {
      this.safeWarn(`event bus publish failed: ${String(err)}`);
    }
  }

  async flush(): Promise<void> {
    await Promise.all(
      [...this.channels].map(
        (channel) =>
          new Promise<void>((resolve) => {
            if (!channel.running && channel.queue.length === 0) resolve();
            else channel.idleWaiters.push(resolve);
          }),
      ),
    );
  }

  droppedCount(subscriberName: string): number {
    return this.droppedByName.get(subscriberName) ?? 0;
  }

  private enqueue(channel: Channel, event: AgentEvent): void {
    // Pending count excludes the event currently being handled (already shifted off).
    if (isDroppable(event.type) && channel.queue.length >= this.capacity) {
      const name = channel.subscriber.name;
      this.droppedByName.set(name, (this.droppedByName.get(name) ?? 0) + 1);
      return;
    }
    channel.queue.push(event);
    if (!channel.running) {
      channel.running = true;
      queueMicrotask(() => void this.consume(channel));
    }
  }

  private async consume(channel: Channel): Promise<void> {
    for (let event = channel.queue.shift(); event; event = channel.queue.shift()) {
      try {
        await channel.subscriber.handle(event);
      } catch (err) {
        this.safeWarn(`subscriber "${channel.subscriber.name}" failed: ${String(err)}`);
      }
    }
    channel.running = false;
    this.notifyIdle(channel);
  }

  private notifyIdle(channel: Channel): void {
    const waiters = channel.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  private safeWarn(message: string): void {
    try {
      this.warn(message);
    } catch {
      // a failing warn sink must not affect publishing
    }
  }
}
