import type { ChatMember } from "grammy/types";
import { MINUTE } from "../domain/clock.ts";
import type { CoreDeps } from "./deps.ts";
import { describeError } from "./deps.ts";

export const ADMIN_CACHE_TTL = 10 * MINUTE;

/** A moderator is the creator, or an administrator who can restrict members. */
export function canModerate(member: ChatMember): boolean {
  if (member.status === "creator") return true;
  return member.status === "administrator" && member.can_restrict_members;
}

/**
 * Who may moderate a chat. The admin list is cached in SQLite for `ADMIN_CACHE_TTL` (one
 * `getChatAdministrators` per chat per TTL, not one call per message) and invalidated whenever a
 * `chat_member` update promotes or demotes someone.
 */
export class AdminService {
  readonly #deps: CoreDeps;
  readonly #inflight = new Map<number, Promise<void>>();

  constructor(deps: CoreDeps) {
    this.#deps = deps;
  }

  async isModerator(chatId: number, userId: number): Promise<boolean> {
    await this.#ensureFresh(chatId);
    return this.#deps.repos.chats.cachedAdmin(chatId, userId)?.canModerate ?? false;
  }

  /** Forces a reload on the next check. */
  invalidate(chatId: number): void {
    this.#deps.repos.chats.invalidateAdmins(chatId);
  }

  async refresh(chatId: number): Promise<void> {
    const { api, repos, clock, me } = this.#deps;
    const admins = await api.getChatAdministrators(chatId);
    repos.chats.replaceAdmins(
      chatId,
      admins
        .filter((a) => !a.user.is_bot)
        .map((a) => ({ userId: a.user.id, canModerate: canModerate(a) })),
      clock.now(),
    );
    const self = admins.find((a) => a.user.id === me.id);
    const botCan =
      self?.status === "administrator" && self.can_restrict_members && self.can_delete_messages;
    repos.chats.setBotCanModerate(chatId, Boolean(botCan), clock.now());
  }

  async #ensureFresh(chatId: number): Promise<void> {
    const { repos, clock, logger } = this.#deps;
    const refreshedAt = repos.chats.adminsRefreshedAt(chatId);
    if (refreshedAt !== null && clock.now() - refreshedAt < ADMIN_CACHE_TTL) return;
    // Concurrent checks for the same chat share one API call.
    let pending = this.#inflight.get(chatId);
    if (!pending) {
      pending = this.refresh(chatId)
        .catch((error: unknown) => {
          // Keep using the stale list rather than locking every admin out.
          logger.warn({ chatId, err: describeError(error) }, "admin list refresh failed");
        })
        .finally(() => this.#inflight.delete(chatId));
      this.#inflight.set(chatId, pending);
    }
    await pending;
  }
}
