/**
 * Work that has to succeed in the end although a database may be away for a while
 * (RES-05). In memory: what is still waiting when the process stops is lost:
 * waiting for it on shutdown comes in a later sprint.
 */

/** How long a job is tried, from the moment it is added. */
export const RETRY_WINDOW_MS = 10 * 60_000;
export const FIRST_DELAY_MS = 1_000;
export const MAX_DELAY_MS = 60_000;
/** Jobs running at a time. The pool has 5 connections, which joins and requests need too. */
export const MAX_RUNNING = 2;

export interface Job {
  /** Must be safe to repeat. */
  run(): Promise<void>;
  /** Called after each failed attempt but the last. */
  failed?(error: unknown, nextTryInMs: number): void;
  /** The time is over. `error` is what the last attempt failed with. */
  giveUp(error: unknown): void;
}

interface Waiting {
  readonly job: Job;
  readonly deadline: number;
  delay: number;
}

export class RetryQueue {
  readonly #ready: Waiting[] = [];
  readonly #timers = new Map<Waiting, NodeJS.Timeout>();
  #running = 0;
  #stopped = false;

  /** Jobs that are not done yet. */
  get size(): number {
    return this.#ready.length + this.#timers.size + this.#running;
  }

  /** Starts the job as soon as there is room for it. Never throws. */
  add(job: Job): void {
    this.#ready.push({ job, deadline: performance.now() + RETRY_WINDOW_MS, delay: FIRST_DELAY_MS });
    this.#next();
  }

  /** Starts nothing more. */
  stop(): void {
    this.#stopped = true;
    for (const timer of this.#timers.values()) clearTimeout(timer);
  }

  #next(): void {
    while (!this.#stopped && this.#running < MAX_RUNNING && this.#ready.length > 0) {
      this.#running++;
      void this.#attempt(this.#ready.shift()!).finally(() => {
        this.#running--;
        this.#next();
      });
    }
  }

  async #attempt(waiting: Waiting): Promise<void> {
    const { job, deadline } = waiting;
    try {
      await job.run();
    } catch (error) {
      const left = deadline - performance.now();
      if (left <= 0) return job.giveUp(error);
      // The last attempt is made when the time is over, not before.
      const delay = Math.min(waiting.delay, left);
      waiting.delay = Math.min(waiting.delay * 2, MAX_DELAY_MS);
      job.failed?.(error, Math.round(delay));
      const timer = setTimeout(() => {
        this.#timers.delete(waiting);
        this.#ready.push(waiting);
        this.#next();
      }, delay);
      timer.unref();
      this.#timers.set(waiting, timer);
    }
  }
}
