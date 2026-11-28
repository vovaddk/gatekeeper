import { type ChatSettings, DEFAULT_SETTINGS, parseStoredSettings } from "../domain/settings.ts";
import { type Db, transaction } from "./database.ts";

export interface ChatRow {
  readonly id: number;
  readonly title: string;
  readonly active: boolean;
  readonly botCanModerate: boolean;
  readonly settings: ChatSettings;
}

interface RawChat {
  id: number;
  title: string;
  active: number;
  bot_can_moderate: number;
  settings: string;
}

function toChat(raw: RawChat): ChatRow {
  return {
    id: raw.id,
    title: raw.title,
    active: raw.active === 1,
    botCanModerate: raw.bot_can_moderate === 1,
    settings: parseStoredSettings(raw.settings),
  };
}

export interface AdminEntry {
  readonly userId: number;
  /** Creator, or administrator with `can_restrict_members`. */
  readonly canModerate: boolean;
}

export class ChatsRepo {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  /** Creates the chat on first sight (default settings) or refreshes its title. */
  upsert(id: number, title: string, now: number): void {
    this.#db
      .prepare(
        `INSERT INTO chats (id, title, settings, created_at, updated_at)
         VALUES (:id, :title, :settings, :now, :now)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, active = 1, updated_at = excluded.updated_at`,
      )
      .run({ id, title, settings: JSON.stringify(DEFAULT_SETTINGS), now });
  }

  /** Inserts the chat with default settings if it is unknown; never touches an existing row. */
  ensure(id: number, title: string, now: number): void {
    this.#db
      .prepare(
        `INSERT INTO chats (id, title, settings, created_at, updated_at)
         VALUES (:id, :title, :settings, :now, :now) ON CONFLICT(id) DO NOTHING`,
      )
      .run({ id, title, settings: JSON.stringify(DEFAULT_SETTINGS), now });
  }

  get(id: number): ChatRow | null {
    const raw = this.#db.prepare("SELECT * FROM chats WHERE id = ?").get(id) as RawChat | undefined;
    return raw ? toChat(raw) : null;
  }

  settings(id: number): ChatSettings {
    return this.get(id)?.settings ?? DEFAULT_SETTINGS;
  }

  saveSettings(id: number, settings: ChatSettings, now: number): void {
    this.#db
      .prepare("UPDATE chats SET settings = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(settings), now, id);
  }

  setActive(id: number, active: boolean, now: number): void {
    this.#db
      .prepare("UPDATE chats SET active = ?, updated_at = ? WHERE id = ?")
      .run(active ? 1 : 0, now, id);
  }

  setBotCanModerate(id: number, can: boolean, now: number): void {
    this.#db
      .prepare("UPDATE chats SET bot_can_moderate = ?, updated_at = ? WHERE id = ?")
      .run(can ? 1 : 0, now, id);
  }

  listActive(): ChatRow[] {
    return (
      this.#db.prepare("SELECT * FROM chats WHERE active = 1").all() as unknown as RawChat[]
    ).map(toChat);
  }

  /** Replaces the cached admin list of a chat. */
  replaceAdmins(chatId: number, admins: readonly AdminEntry[], now: number): void {
    transaction(this.#db, () => {
      this.#db.prepare("DELETE FROM chat_admins WHERE chat_id = ?").run(chatId);
      const insert = this.#db.prepare(
        "INSERT INTO chat_admins (chat_id, user_id, can_moderate) VALUES (?, ?, ?)",
      );
      for (const admin of admins) insert.run(chatId, admin.userId, admin.canModerate ? 1 : 0);
      this.#db.prepare("UPDATE chats SET admins_refreshed_at = ? WHERE id = ?").run(now, chatId);
    });
  }

  adminsRefreshedAt(chatId: number): number | null {
    const row = this.#db
      .prepare("SELECT admins_refreshed_at AS at FROM chats WHERE id = ?")
      .get(chatId) as { at: number | null } | undefined;
    return row?.at ?? null;
  }

  invalidateAdmins(chatId: number): void {
    this.#db.prepare("UPDATE chats SET admins_refreshed_at = NULL WHERE id = ?").run(chatId);
  }

  cachedAdmin(chatId: number, userId: number): AdminEntry | null {
    const row = this.#db
      .prepare("SELECT can_moderate FROM chat_admins WHERE chat_id = ? AND user_id = ?")
      .get(chatId, userId) as { can_moderate: number } | undefined;
    return row ? { userId, canModerate: row.can_moderate === 1 } : null;
  }

  /** Active chats in which the user is a cached moderator (re-verified when opened). */
  chatsModeratedBy(userId: number): { id: number; title: string }[] {
    return this.#db
      .prepare(
        `SELECT c.id, c.title FROM chat_admins a JOIN chats c ON c.id = a.chat_id
         WHERE a.user_id = ? AND a.can_moderate = 1 AND c.active = 1 ORDER BY c.title`,
      )
      .all(userId) as { id: number; title: string }[];
  }
}
