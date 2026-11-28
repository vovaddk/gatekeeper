import type { CaptchaMode, Challenge } from "../domain/captcha.ts";
import type { Db } from "./database.ts";

export type VerificationStatus = "pending" | "passed" | "failed" | "expired" | "cancelled";

export interface Verification {
  readonly id: number;
  readonly chatId: number;
  readonly userId: number;
  readonly userName: string;
  readonly mode: CaptchaMode;
  readonly prompt: string;
  readonly options: readonly string[];
  readonly answerIndex: number;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly messageId: number | null;
  readonly status: VerificationStatus;
  readonly createdAt: number;
  readonly expiresAt: number;
}

interface Raw {
  id: number;
  chat_id: number;
  user_id: number;
  user_name: string;
  mode: CaptchaMode;
  prompt: string;
  options: string;
  answer_index: number;
  attempts: number;
  max_attempts: number;
  message_id: number | null;
  status: VerificationStatus;
  created_at: number;
  expires_at: number;
}

function toVerification(raw: Raw): Verification {
  return {
    id: raw.id,
    chatId: raw.chat_id,
    userId: raw.user_id,
    userName: raw.user_name,
    mode: raw.mode,
    prompt: raw.prompt,
    options: JSON.parse(raw.options) as string[],
    answerIndex: raw.answer_index,
    attempts: raw.attempts,
    maxAttempts: raw.max_attempts,
    messageId: raw.message_id,
    status: raw.status,
    createdAt: raw.created_at,
    expiresAt: raw.expires_at,
  };
}

export class VerificationsRepo {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  /** Inserts a pending verification; returns null if one is already pending for this member. */
  create(input: {
    chatId: number;
    userId: number;
    userName: string;
    challenge: Challenge;
    maxAttempts: number;
    now: number;
    expiresAt: number;
  }): Verification | null {
    const raw = this.#db
      .prepare(
        `INSERT INTO verifications
           (chat_id, user_id, user_name, mode, prompt, options, answer_index, max_attempts, created_at, expires_at)
         VALUES (:chatId, :userId, :userName, :mode, :prompt, :options, :answerIndex, :maxAttempts, :now, :expiresAt)
         ON CONFLICT DO NOTHING
         RETURNING *`,
      )
      .get({
        chatId: input.chatId,
        userId: input.userId,
        userName: input.userName,
        mode: input.challenge.mode,
        prompt: input.challenge.prompt,
        options: JSON.stringify(input.challenge.options),
        answerIndex: input.challenge.answerIndex,
        maxAttempts: input.maxAttempts,
        now: input.now,
        expiresAt: input.expiresAt,
      }) as Raw | undefined;
    return raw ? toVerification(raw) : null;
  }

  get(id: number): Verification | null {
    const raw = this.#db.prepare("SELECT * FROM verifications WHERE id = ?").get(id) as
      Raw | undefined;
    return raw ? toVerification(raw) : null;
  }

  pendingFor(chatId: number, userId: number): Verification | null {
    const raw = this.#db
      .prepare(
        "SELECT * FROM verifications WHERE chat_id = ? AND user_id = ? AND status = 'pending'",
      )
      .get(chatId, userId) as Raw | undefined;
    return raw ? toVerification(raw) : null;
  }

  latestId(chatId: number, userId: number): number | null {
    const row = this.#db
      .prepare("SELECT MAX(id) AS id FROM verifications WHERE chat_id = ? AND user_id = ?")
      .get(chatId, userId) as { id: number | null } | undefined;
    return row?.id ?? null;
  }

  setMessageId(id: number, messageId: number): void {
    this.#db.prepare("UPDATE verifications SET message_id = ? WHERE id = ?").run(messageId, id);
  }

  /** Counts a wrong answer; returns the new attempt count, or null if no longer pending. */
  addAttempt(id: number): number | null {
    const row = this.#db
      .prepare(
        "UPDATE verifications SET attempts = attempts + 1 WHERE id = ? AND status = 'pending' RETURNING attempts",
      )
      .get(id) as { attempts: number } | undefined;
    return row?.attempts ?? null;
  }

  /**
   * Compare-and-set from `pending` to a final status. Exactly one caller wins, so a button press
   * racing the timeout job can never both pass and kick the same member.
   */
  resolve(id: number, status: Exclude<VerificationStatus, "pending">, now: number): boolean {
    const result = this.#db
      .prepare(
        "UPDATE verifications SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'",
      )
      .run(status, now, id);
    return result.changes === 1;
  }

  countSince(chatId: number, since: number): Record<VerificationStatus, number> {
    const rows = this.#db
      .prepare(
        "SELECT status, COUNT(*) AS n FROM verifications WHERE chat_id = ? AND created_at >= ? GROUP BY status",
      )
      .all(chatId, since) as { status: VerificationStatus; n: number }[];
    const out: Record<VerificationStatus, number> = {
      pending: 0,
      passed: 0,
      failed: 0,
      expired: 0,
      cancelled: 0,
    };
    for (const row of rows) out[row.status] = row.n;
    return out;
  }
}
