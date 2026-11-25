/** The queue's public shape, and the refusal a route turns into a 404 or a 409 (0026). */

import type { Actor, MergeQueueRecord, PullRecord } from "../../store/types";

export interface MergeQueueService {
  enqueue(key: string, pull: PullRecord, actor: Actor): Promise<MergeQueueRecord>;
  remove(key: string, pullNumber: number): Promise<void>;
  list(key: string): Promise<MergeQueueRecord[]>;
  kick(key: string): void;
  /** Resume entries left queued by a previous process, and start the reclaim sweep. */
  start(): Promise<void>;
  stop(): void;
}

export class MergeQueueError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "MergeQueueError";
    this.status = status;
  }
}
