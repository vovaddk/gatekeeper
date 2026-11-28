import type { Db } from "./database.ts";

export type AuditAction =
  | "captcha_started"
  | "captcha_passed"
  | "captcha_failed"
  | "captcha_expired"
  | "captcha_cancelled"
  | "captcha_skipped"
  | "message_deleted"
  | "user_muted"
  | "user_banned"
  | "user_kicked"
  | "user_unmuted"
  | "user_unbanned"
  | "reported"
  | "verdict_spam"
  | "verdict_ham"
  | "trusted"
  | "untrusted"
  | "settings_changed"
  | "action_failed"
  | "bot_added"
  | "bot_removed";

export type Actor = "bot" | "admin" | "system";

export interface AuditEntry {
  readonly chatId: number;
  readonly at: number;
  readonly actor: Actor;
  readonly actorId?: number | null;
  readonly action: AuditAction;
  readonly targetUserId?: number | null;
  readonly sampleId?: number | null;
  readonly details?: Record<string, unknown>;
}

export interface AuditRow extends AuditEntry {
  readonly id: number;
}

interface Raw {
  id: number;
  chat_id: number;
  at: number;
  actor: Actor;
  actor_id: number | null;
  action: AuditAction;
  target_user_id: number | null;
  sample_id: number | null;
  details: string;
}

/** Append-only log of every action the bot or an admin took. */
export class AuditRepo {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  log(entry: AuditEntry): void {
    this.#db
      .prepare(
        `INSERT INTO audit_log (chat_id, at, actor, actor_id, action, target_user_id, sample_id, details)
         VALUES (:chatId, :at, :actor, :actorId, :action, :targetUserId, :sampleId, :details)`,
      )
      .run({
        chatId: entry.chatId,
        at: entry.at,
        actor: entry.actor,
        actorId: entry.actorId ?? null,
        action: entry.action,
        targetUserId: entry.targetUserId ?? null,
        sampleId: entry.sampleId ?? null,
        details: JSON.stringify(entry.details ?? {}),
      });
  }

  recent(chatId: number, limit: number): AuditRow[] {
    return (
      this.#db
        .prepare("SELECT * FROM audit_log WHERE chat_id = ? ORDER BY at DESC, id DESC LIMIT ?")
        .all(chatId, limit) as unknown as Raw[]
    ).map((raw) => ({
      id: raw.id,
      chatId: raw.chat_id,
      at: raw.at,
      actor: raw.actor,
      actorId: raw.actor_id,
      action: raw.action,
      targetUserId: raw.target_user_id,
      sampleId: raw.sample_id,
      details: JSON.parse(raw.details) as Record<string, unknown>,
    }));
  }

  countByAction(
    chatId: number,
    since: number,
    until: number,
  ): Partial<Record<AuditAction, number>> {
    const rows = this.#db
      .prepare(
        "SELECT action, COUNT(*) AS n FROM audit_log WHERE chat_id = ? AND at >= ? AND at <= ? GROUP BY action",
      )
      .all(chatId, since, until) as { action: AuditAction; n: number }[];
    return Object.fromEntries(rows.map((r) => [r.action, r.n]));
  }

  /** Rule ids that fired in reports/actions, with counts (from the `rules` detail). */
  topRules(
    chatId: number,
    since: number,
    until: number,
    limit: number,
  ): { rule: string; n: number }[] {
    return this.#db
      .prepare(
        `SELECT j.value AS rule, COUNT(*) AS n
         FROM audit_log a, json_each(a.details, '$.rules') j
         WHERE a.chat_id = ? AND a.at >= ? AND a.at <= ? AND a.action = 'reported'
         GROUP BY j.value ORDER BY n DESC, rule LIMIT ?`,
      )
      .all(chatId, since, until, limit) as { rule: string; n: number }[];
  }
}

export class CountersRepo {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  incrementMessages(chatId: number, day: string): void {
    this.#db
      .prepare(
        `INSERT INTO daily_counters (chat_id, day, messages) VALUES (?, ?, 1)
         ON CONFLICT(chat_id, day) DO UPDATE SET messages = messages + 1`,
      )
      .run(chatId, day);
  }

  messagesBetween(chatId: number, fromDay: string, toDayExclusive: string): number {
    const row = this.#db
      .prepare(
        "SELECT COALESCE(SUM(messages), 0) AS n FROM daily_counters WHERE chat_id = ? AND day >= ? AND day < ?",
      )
      .get(chatId, fromDay, toDayExclusive) as { n: number };
    return row.n;
  }
}
