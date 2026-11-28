import type { InlineKeyboardMarkup } from "grammy/types";
import { captchaCallbackData, createChallenge, isCorrect } from "../domain/captcha.ts";
import type { ChatSettings } from "../domain/settings.ts";
import { transaction } from "../db/database.ts";
import type { Verification } from "../db/verifications.ts";
import { mentionHtml, t } from "../i18n.ts";
import type { AdminService } from "./admins.ts";
import {
  type CoreDeps,
  MUTED,
  UNRESTRICTED,
  describeError,
  isSettledError,
  untilDate,
} from "./deps.ts";

export interface Joiner {
  readonly id: number;
  readonly name: string;
  readonly isBot: boolean;
}

export type JoinOutcome =
  | "started"
  | "already_pending"
  | "skipped_bot"
  | "skipped_disabled"
  | "skipped_added_by_admin"
  | "restrict_failed";

export type AnswerOutcome =
  | { readonly kind: "passed" }
  | { readonly kind: "wrong"; readonly attemptsLeft: number }
  | { readonly kind: "failed" }
  | { readonly kind: "not_yours" }
  | { readonly kind: "inactive" };

function keyboard(
  v: Pick<Verification, "id" | "mode" | "options">,
  lang: ChatSettings["language"],
): InlineKeyboardMarkup {
  const labels = v.mode === "button" ? [t(lang).captchaHumanButton] : v.options;
  const buttons = labels.map((text, index) => ({
    text,
    callback_data: captchaCallbackData(v.id, index),
  }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 3) rows.push(buttons.slice(i, i + 3));
  return { inline_keyboard: rows };
}

/**
 * Join verification. The newcomer is restricted at once, gets a captcha, and is removed (ban +
 * immediate unban, so they can come back and retry) if they don't answer in time. State lives in
 * the `verifications` table and the timeout in the durable `jobs` table, so a restart in the
 * middle of a captcha changes nothing.
 */
export class VerificationService {
  readonly #deps: CoreDeps;
  readonly #admins: AdminService;

  constructor(deps: CoreDeps, admins: AdminService) {
    this.#deps = deps;
    this.#admins = admins;
  }

  async onJoin(
    chatId: number,
    chatTitle: string,
    user: Joiner,
    addedBy: number | null,
  ): Promise<JoinOutcome> {
    const { repos, clock, api, rng, logger } = this.#deps;
    const now = clock.now();
    repos.chats.ensure(chatId, chatTitle, now);
    if (user.isBot) return "skipped_bot";
    const settings = repos.chats.settings(chatId);
    if (repos.verifications.pendingFor(chatId, user.id)) return "already_pending";
    repos.members.recordJoin(chatId, user.id, now);

    if (!settings.captcha.enabled) {
      repos.members.markVerified(chatId, user.id, now);
      return "skipped_disabled";
    }
    if (
      addedBy !== null &&
      addedBy !== user.id &&
      (await this.#admins.isModerator(chatId, addedBy))
    ) {
      repos.members.markVerified(chatId, user.id, now);
      repos.audit.log({
        chatId,
        at: now,
        actor: "bot",
        action: "captcha_skipped",
        targetUserId: user.id,
        details: { addedBy },
      });
      return "skipped_added_by_admin";
    }

    const challenge = createChallenge(settings.captcha.mode, rng);
    const expiresAt = now + settings.captcha.timeoutSeconds * 1000;
    // The verification and its timeout job are written together *before* any API call: if the
    // process dies right after restricting the member, the timeout still fires.
    const verification = transaction(this.#deps.db, () => {
      const created = repos.verifications.create({
        chatId,
        userId: user.id,
        userName: user.name,
        challenge,
        maxAttempts: settings.captcha.maxAttempts,
        now,
        expiresAt,
      });
      if (created) {
        repos.jobs.enqueue(
          {
            type: "captcha.timeout",
            chatId,
            payload: { verificationId: created.id },
            runAt: expiresAt,
            dedupeKey: `captcha:${created.id}`,
          },
          now,
        );
      }
      return created;
    });
    if (!verification) return "already_pending";

    try {
      await api.restrictChatMember(chatId, user.id, MUTED);
    } catch (error) {
      // No rights (or the member already left): don't leave a captcha nobody can enforce.
      logger.warn({ chatId, userId: user.id, err: describeError(error) }, "restrict failed");
      repos.verifications.resolve(verification.id, "cancelled", now);
      repos.jobs.cancelByKey(`captcha:${verification.id}`);
      repos.audit.log({
        chatId,
        at: now,
        actor: "bot",
        action: "action_failed",
        targetUserId: user.id,
        details: { method: "restrictChatMember", error: describeError(error) },
      });
      return "restrict_failed";
    }

    const text = t(settings.language);
    const name = mentionHtml(user.id, user.name);
    const seconds = settings.captcha.timeoutSeconds;
    const prompt =
      verification.mode === "button"
        ? text.captchaButton(name, seconds)
        : verification.mode === "emoji"
          ? text.captchaEmoji(name, verification.prompt, seconds)
          : text.captchaMath(name, verification.prompt, seconds);
    try {
      const sent = await api.sendMessage(chatId, prompt, {
        parse_mode: "HTML",
        reply_markup: keyboard(verification, settings.language),
      });
      repos.verifications.setMessageId(verification.id, sent.message_id);
    } catch (error) {
      // The timeout job still removes the member; log and carry on.
      logger.warn({ chatId, err: describeError(error) }, "could not send captcha");
    }
    repos.audit.log({
      chatId,
      at: now,
      actor: "bot",
      action: "captcha_started",
      targetUserId: user.id,
      details: { verificationId: verification.id, mode: verification.mode },
    });
    return "started";
  }

  /** A captcha button was pressed by `userId`. */
  async onAnswer(verificationId: number, userId: number, index: number): Promise<AnswerOutcome> {
    const { repos, clock } = this.#deps;
    const v = repos.verifications.get(verificationId);
    if (!v || v.status !== "pending") return { kind: "inactive" };
    if (v.userId !== userId) return { kind: "not_yours" };
    if (clock.now() >= v.expiresAt) {
      // The timeout job hasn't run yet; it will remove the member (or already is).
      return { kind: "inactive" };
    }
    if (isCorrect(v, index)) {
      if (!repos.verifications.resolve(v.id, "passed", clock.now())) return { kind: "inactive" };
      await this.#pass(v);
      return { kind: "passed" };
    }
    const attempts = repos.verifications.addAttempt(v.id);
    if (attempts === null) return { kind: "inactive" };
    if (attempts >= v.maxAttempts) {
      if (repos.verifications.resolve(v.id, "failed", clock.now())) {
        await this.#deleteCaptcha(v);
        repos.audit.log({
          chatId: v.chatId,
          at: clock.now(),
          actor: "bot",
          action: "captcha_failed",
          targetUserId: v.userId,
        });
        try {
          await this.#kick(v);
          repos.jobs.cancelByKey(`captcha:${v.id}`);
        } catch (error) {
          // Let the durable job retry the removal right away.
          this.#deps.logger.warn(
            { chatId: v.chatId, err: describeError(error) },
            "kick failed, job will retry",
          );
          repos.jobs.reschedule(`captcha:${v.id}`, clock.now());
        }
      }
      return { kind: "failed" };
    }
    return { kind: "wrong", attemptsLeft: v.maxAttempts - attempts };
  }

  /**
   * The timeout job. Expires a pending captcha, then removes the member. Safe to run again: the
   * compare-and-set lets only one caller expire it, and the kick is what gets retried when the
   * Bot API fails (the job rethrows, the scheduler backs off and runs it again).
   */
  async onTimeout(verificationId: number): Promise<void> {
    const { repos, clock } = this.#deps;
    let v = repos.verifications.get(verificationId);
    if (!v) return;
    if (v.status === "pending" && repos.verifications.resolve(v.id, "expired", clock.now())) {
      await this.#deleteCaptcha(v);
      repos.audit.log({
        chatId: v.chatId,
        at: clock.now(),
        actor: "bot",
        action: "captcha_expired",
        targetUserId: v.userId,
      });
    }
    v = repos.verifications.get(verificationId);
    if (v && (v.status === "expired" || v.status === "failed")) await this.#kick(v);
  }

  /** The member left (or was removed by someone else) mid-captcha. */
  async onLeave(chatId: number, userId: number): Promise<void> {
    const { repos, clock } = this.#deps;
    const v = repos.verifications.pendingFor(chatId, userId);
    if (!v || !repos.verifications.resolve(v.id, "cancelled", clock.now())) return;
    repos.jobs.cancelByKey(`captcha:${v.id}`);
    await this.#deleteCaptcha(v);
    repos.audit.log({
      chatId,
      at: clock.now(),
      actor: "bot",
      action: "captcha_cancelled",
      targetUserId: userId,
    });
  }

  async #pass(v: Verification): Promise<void> {
    const { repos, clock, api, logger } = this.#deps;
    repos.jobs.cancelByKey(`captcha:${v.id}`);
    repos.members.markVerified(v.chatId, v.userId, clock.now());
    try {
      await api.restrictChatMember(v.chatId, v.userId, UNRESTRICTED);
    } catch (error) {
      logger.warn({ chatId: v.chatId, err: describeError(error) }, "could not lift restriction");
    }
    await this.#deleteCaptcha(v);
    repos.audit.log({
      chatId: v.chatId,
      at: clock.now(),
      actor: "bot",
      action: "captcha_passed",
      targetUserId: v.userId,
      details: { seconds: Math.round((clock.now() - v.createdAt) / 1000) },
    });
  }

  /**
   * Kick = ban + unban: the member is removed but may join again and retry. Skipped when a newer
   * verification exists (they already rejoined), so a retried job never kicks a verified member.
   */
  async #kick(v: Verification): Promise<void> {
    const { repos, clock, api } = this.#deps;
    if (repos.verifications.latestId(v.chatId, v.userId) !== v.id) return;
    try {
      // A short ban is lifted by Telegram itself even if the unban below never happens.
      await api.banChatMember(v.chatId, v.userId, { until_date: untilDate(clock.now(), 60_000) });
      await api.unbanChatMember(v.chatId, v.userId, { only_if_banned: true });
    } catch (error) {
      if (isSettledError(error)) return; // already gone
      throw error;
    }
    repos.audit.log({
      chatId: v.chatId,
      at: clock.now(),
      actor: "bot",
      action: "user_kicked",
      targetUserId: v.userId,
      details: { reason: v.status },
    });
  }

  async #deleteCaptcha(v: Verification): Promise<void> {
    if (v.messageId === null) return;
    try {
      await this.#deps.api.deleteMessage(v.chatId, v.messageId);
    } catch (error) {
      if (!isSettledError(error)) {
        this.#deps.logger.warn(
          { chatId: v.chatId, err: describeError(error) },
          "could not delete captcha",
        );
      }
    }
  }
}
