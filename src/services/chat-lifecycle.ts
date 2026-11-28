import type { ChatMember } from "grammy/types";
import { t } from "../i18n.ts";
import type { AdminService } from "./admins.ts";
import { type CoreDeps, describeError } from "./deps.ts";
import type { StatsService } from "./stats.ts";

function isIn(member: ChatMember): boolean {
  return (
    member.status === "member" ||
    member.status === "administrator" ||
    member.status === "creator" ||
    (member.status === "restricted" && member.is_member)
  );
}

function botCanModerate(member: ChatMember): boolean {
  return (
    member.status === "administrator" && member.can_restrict_members && member.can_delete_messages
  );
}

export type BotStatusOutcome = "joined" | "promoted" | "updated" | "left" | "not_allowed";

/** Reacts to `my_chat_member`: the bot being added, promoted, demoted or removed. */
export class ChatLifecycleService {
  readonly #deps: CoreDeps;
  readonly #admins: AdminService;
  readonly #stats: StatsService;

  constructor(deps: CoreDeps, admins: AdminService, stats: StatsService) {
    this.#deps = deps;
    this.#admins = admins;
    this.#stats = stats;
  }

  isAllowed(chatId: number): boolean {
    const allowed = this.#deps.config.allowedChatIds;
    return allowed.length === 0 || allowed.includes(chatId);
  }

  async onBotStatus(
    chat: { id: number; title: string },
    before: ChatMember,
    after: ChatMember,
    by: number | null,
  ): Promise<BotStatusOutcome> {
    const { repos, clock, api, logger } = this.#deps;
    const now = clock.now();
    if (!isIn(after)) {
      repos.chats.ensure(chat.id, chat.title, now);
      repos.chats.setActive(chat.id, false, now);
      repos.jobs.cancelForChat(chat.id);
      repos.audit.log({
        chatId: chat.id,
        at: now,
        actor: "system",
        action: "bot_removed",
        actorId: by,
      });
      return "left";
    }
    if (!this.isAllowed(chat.id)) {
      logger.warn({ chatId: chat.id }, "added to a chat outside ALLOWED_CHAT_IDS, leaving");
      await api.leaveChat(chat.id).catch(() => undefined);
      return "not_allowed";
    }
    repos.chats.upsert(chat.id, chat.title, now);
    const canModerate = botCanModerate(after);
    repos.chats.setBotCanModerate(chat.id, canModerate, now);
    this.#admins.invalidate(chat.id);
    const lang = repos.chats.settings(chat.id).language;
    const say = (text: string) =>
      api.sendMessage(chat.id, text, { parse_mode: "HTML" }).catch((error: unknown) => {
        logger.warn({ chatId: chat.id, err: describeError(error) }, "could not post in chat");
      });

    if (!isIn(before)) {
      repos.audit.log({
        chatId: chat.id,
        at: now,
        actor: "system",
        action: "bot_added",
        actorId: by,
      });
      this.#stats.scheduleWeekly(chat.id);
      await say(canModerate ? t(lang).help : t(lang).botAdded);
      return "joined";
    }
    if (canModerate && !botCanModerate(before)) {
      this.#stats.scheduleWeekly(chat.id);
      await say(t(lang).help);
      return "promoted";
    }
    if (!canModerate && botCanModerate(before)) await say(t(lang).botMissingRights);
    return "updated";
  }
}
