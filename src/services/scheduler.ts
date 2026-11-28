import { MINUTE } from "../domain/clock.ts";
import type { Job, JobType } from "../db/jobs.ts";
import type { CoreDeps } from "./deps.ts";
import { describeError } from "./deps.ts";

export type JobHandler = (job: Job) => Promise<void>;

export const MAX_ATTEMPTS = 8;
const LEASE_MS = 2 * MINUTE;

/** 5 s, 10 s, 20 s … capped at 10 min. */
export function backoff(attempts: number): number {
  return Math.min(10 * MINUTE, 5000 * 2 ** Math.max(0, attempts - 1));
}

/**
 * Polls the durable job table. Each tick leases the due jobs and runs them concurrently: one
 * slow chat (or a 429 being waited out by auto-retry) doesn't hold up the others. A failing job
 * is retried with exponential backoff and parked as `dead` after `MAX_ATTEMPTS`.
 */
export class Scheduler {
  readonly #deps: CoreDeps;
  readonly #handlers: Readonly<Record<JobType, JobHandler>>;
  #timer: NodeJS.Timeout | null = null;
  #running: Promise<number> | null = null;

  constructor(deps: CoreDeps, handlers: Readonly<Record<JobType, JobHandler>>) {
    this.#deps = deps;
    this.#handlers = handlers;
  }

  /** Runs every due job once. Overlapping calls share the same run. */
  tick(batch = 50): Promise<number> {
    this.#running ??= this.#run(batch).finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async #run(batch: number): Promise<number> {
    const { repos, clock, logger } = this.#deps;
    const jobs = repos.jobs.lease(clock.now(), batch, LEASE_MS);
    await Promise.all(
      jobs.map(async (job) => {
        try {
          await this.#handlers[job.type](job);
          repos.jobs.complete(job.id);
        } catch (error) {
          const retryAt = job.attempts >= MAX_ATTEMPTS ? null : clock.now() + backoff(job.attempts);
          repos.jobs.fail(job.id, describeError(error), retryAt);
          logger.warn(
            {
              jobId: job.id,
              type: job.type,
              attempts: job.attempts,
              dead: retryAt === null,
              err: describeError(error),
            },
            "job failed",
          );
        }
      }),
    );
    return jobs.length;
  }

  start(intervalMs: number): void {
    if (this.#timer) return;
    const loop = () => {
      void this.tick().finally(() => {
        if (this.#timer) this.#timer = setTimeout(loop, intervalMs);
      });
    };
    this.#timer = setTimeout(loop, 0);
  }

  async stop(): Promise<void> {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    await this.#running;
  }
}
