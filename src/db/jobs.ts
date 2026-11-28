import type { Db } from "./database.ts";

export type JobType = "captcha.timeout" | "message.delete" | "stats.weekly" | "maintenance.daily";

export interface Job {
  readonly id: number;
  readonly type: JobType;
  readonly chatId: number | null;
  readonly payload: Record<string, unknown>;
  readonly runAt: number;
  readonly attempts: number;
  readonly dedupeKey: string | null;
}

interface Raw {
  id: number;
  type: JobType;
  chat_id: number | null;
  payload: string;
  run_at: number;
  attempts: number;
  dedupe_key: string | null;
}

function toJob(raw: Raw): Job {
  return {
    id: raw.id,
    type: raw.type,
    chatId: raw.chat_id,
    payload: JSON.parse(raw.payload) as Record<string, unknown>,
    runAt: raw.run_at,
    attempts: raw.attempts,
    dedupeKey: raw.dedupe_key,
  };
}

export interface EnqueueInput {
  readonly type: JobType;
  readonly chatId?: number | null;
  readonly payload?: Record<string, unknown>;
  readonly runAt: number;
  /** A second job with the same key is ignored (idempotent scheduling). */
  readonly dedupeKey?: string;
}

/**
 * A durable job queue in SQLite. Jobs are *leased*, not popped: a worker that crashes mid-job
 * leaves the lease to expire, and the job runs again. Handlers must therefore be idempotent.
 */
export class JobsRepo {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  enqueue(input: EnqueueInput, now: number): boolean {
    const result = this.#db
      .prepare(
        `INSERT INTO jobs (type, chat_id, payload, run_at, dedupe_key, created_at)
         VALUES (:type, :chatId, :payload, :runAt, :dedupeKey, :now)
         ON CONFLICT(dedupe_key) DO NOTHING`,
      )
      .run({
        type: input.type,
        chatId: input.chatId ?? null,
        payload: JSON.stringify(input.payload ?? {}),
        runAt: input.runAt,
        dedupeKey: input.dedupeKey ?? null,
        now,
      });
    return result.changes === 1;
  }

  /** Atomically leases up to `limit` due jobs. Two pollers never get the same job. */
  lease(now: number, limit: number, leaseMs: number): Job[] {
    const rows = this.#db
      .prepare(
        `UPDATE jobs SET locked_until = :lockedUntil, attempts = attempts + 1
         WHERE id IN (
           SELECT id FROM jobs
           WHERE status = 'pending' AND run_at <= :now AND (locked_until IS NULL OR locked_until <= :now)
           ORDER BY run_at, id LIMIT :limit
         )
         RETURNING id, type, chat_id, payload, run_at, attempts, dedupe_key`,
      )
      .all({ now, limit, lockedUntil: now + leaseMs }) as unknown as Raw[];
    return rows.map(toJob).sort((a, b) => a.runAt - b.runAt || a.id - b.id);
  }

  complete(id: number): void {
    this.#db.prepare("DELETE FROM jobs WHERE id = ?").run(id);
  }

  /** Reschedules a failed job, or marks it dead when `retryAt` is null. */
  fail(id: number, error: string, retryAt: number | null): void {
    this.#db
      .prepare(
        `UPDATE jobs SET locked_until = NULL, last_error = :error,
           status = CASE WHEN :retryAt IS NULL THEN 'dead' ELSE 'pending' END,
           run_at = COALESCE(:retryAt, run_at)
         WHERE id = :id`,
      )
      .run({ id, error: error.slice(0, 1000), retryAt });
  }

  /** Moves a pending job to `runAt` (e.g. "now") and releases its lease. */
  reschedule(dedupeKey: string, runAt: number): void {
    this.#db
      .prepare(
        "UPDATE jobs SET run_at = ?, locked_until = NULL WHERE dedupe_key = ? AND status = 'pending'",
      )
      .run(runAt, dedupeKey);
  }

  cancelByKey(dedupeKey: string): boolean {
    return (
      this.#db
        .prepare("DELETE FROM jobs WHERE dedupe_key = ? AND status = 'pending'")
        .run(dedupeKey).changes > 0
    );
  }

  cancelForChat(chatId: number, type?: JobType): number {
    const result = type
      ? this.#db.prepare("DELETE FROM jobs WHERE chat_id = ? AND type = ?").run(chatId, type)
      : this.#db.prepare("DELETE FROM jobs WHERE chat_id = ?").run(chatId);
    return Number(result.changes);
  }

  hasPending(type: JobType, chatId: number | null): boolean {
    const row = this.#db
      .prepare(
        "SELECT 1 AS x FROM jobs WHERE type = ? AND chat_id IS ? AND status = 'pending' LIMIT 1",
      )
      .get(type, chatId);
    return row !== undefined;
  }

  pending(): Job[] {
    return (
      this.#db
        .prepare("SELECT * FROM jobs WHERE status = 'pending' ORDER BY run_at, id")
        .all() as unknown as Raw[]
    ).map(toJob);
  }

  dead(): Job[] {
    return (
      this.#db
        .prepare("SELECT * FROM jobs WHERE status = 'dead' ORDER BY id")
        .all() as unknown as Raw[]
    ).map(toJob);
  }
}
