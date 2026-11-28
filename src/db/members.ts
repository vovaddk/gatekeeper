import type { Tenure } from "../domain/features.ts";
import { HOUR } from "../domain/clock.ts";
import type { Db } from "./database.ts";

interface RawMember {
  first_seen_at: number;
  joined_at: number | null;
  verified_at: number | null;
  message_count: number;
  trusted: number;
}

export interface MemberRow {
  readonly firstSeenAt: number;
  readonly joinedAt: number | null;
  readonly verifiedAt: number | null;
  readonly messageCount: number;
  readonly trusted: boolean;
}

export class MembersRepo {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  get(chatId: number, userId: number): MemberRow | null {
    const raw = this.#db
      .prepare("SELECT * FROM members WHERE chat_id = ? AND user_id = ?")
      .get(chatId, userId) as RawMember | undefined;
    if (!raw) return null;
    return {
      firstSeenAt: raw.first_seen_at,
      joinedAt: raw.joined_at,
      verifiedAt: raw.verified_at,
      messageCount: raw.message_count,
      trusted: raw.trusted === 1,
    };
  }

  /** An observed join restarts the newcomer clock and clears an earlier verification. */
  recordJoin(chatId: number, userId: number, now: number): void {
    this.#db
      .prepare(
        `INSERT INTO members (chat_id, user_id, first_seen_at, joined_at)
         VALUES (:chatId, :userId, :now, :now)
         ON CONFLICT(chat_id, user_id) DO UPDATE SET
           joined_at = :now, verified_at = NULL, message_count = 0`,
      )
      .run({ chatId, userId, now });
  }

  /**
   * Counts a message and returns the tenure *before* it. A member seen for the first time
   * without an observed join was in the chat before the bot: `hoursInChat` is null.
   */
  recordMessage(chatId: number, userId: number, now: number): Tenure {
    const before = this.get(chatId, userId);
    this.#db
      .prepare(
        `INSERT INTO members (chat_id, user_id, first_seen_at, message_count)
         VALUES (:chatId, :userId, :now, 1)
         ON CONFLICT(chat_id, user_id) DO UPDATE SET message_count = message_count + 1`,
      )
      .run({ chatId, userId, now });
    return tenureOf(before, now);
  }

  markVerified(chatId: number, userId: number, now: number): void {
    this.#db
      .prepare(
        `INSERT INTO members (chat_id, user_id, first_seen_at, joined_at, verified_at)
         VALUES (:chatId, :userId, :now, :now, :now)
         ON CONFLICT(chat_id, user_id) DO UPDATE SET verified_at = :now`,
      )
      .run({ chatId, userId, now });
  }

  setTrusted(chatId: number, userId: number, trusted: boolean, now: number): void {
    this.#db
      .prepare(
        `INSERT INTO members (chat_id, user_id, first_seen_at, trusted) VALUES (:chatId, :userId, :now, :t)
         ON CONFLICT(chat_id, user_id) DO UPDATE SET trusted = :t`,
      )
      .run({ chatId, userId, now, t: trusted ? 1 : 0 });
  }
}

export function tenureOf(member: MemberRow | null, now: number): Tenure {
  if (!member) return { hoursInChat: null, messageCount: 0, verified: true, trusted: false };
  return {
    hoursInChat: member.joinedAt === null ? null : Math.max(0, (now - member.joinedAt) / HOUR),
    messageCount: member.messageCount,
    verified: member.joinedAt === null || member.verifiedAt !== null,
    trusted: member.trusted,
  };
}
