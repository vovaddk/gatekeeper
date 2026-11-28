import type { Label } from "../domain/bayes.ts";
import { includesDelete } from "../domain/decision.ts";
import { extractFeatures } from "../domain/features.ts";
import { tenureOf } from "../db/members.ts";
import type { Sample } from "../db/samples.ts";
import { escapeHtml, mentionHtml, t } from "../i18n.ts";
import type { AdminService } from "./admins.ts";
import type { ClassifierService } from "./classifier.ts";
import { type CoreDeps, UNRESTRICTED, describeError, isSettledError } from "./deps.ts";
import type { IncomingMessage } from "./moderation.ts";

export type VerdictResult = "applied" | "already" | "forbidden" | "not_found";

export interface Reviewer {
  readonly id: number;
  readonly name: string;
}

/**
 * Admin verdicts: the only thing that trains the spam model with spam examples. A verdict also
 * settles the member's fate: "spam" deletes and bans, "not spam" lifts whatever the bot did.
 */
export class ReviewService {
  readonly #deps: CoreDeps;
  readonly #admins: AdminService;
  readonly #classifier: ClassifierService;

  constructor(deps: CoreDeps, admins: AdminService, classifier: ClassifierService) {
    this.#deps = deps;
    this.#admins = admins;
    this.#classifier = classifier;
  }

  async verdict(
    sampleId: number,
    reviewer: Reviewer,
    label: Label,
    options: { skipAuth?: boolean } = {},
  ): Promise<VerdictResult> {
    const { repos, clock } = this.#deps;
    const sample = repos.samples.get(sampleId);
    if (!sample) return "not_found";
    if (!options.skipAuth && !(await this.#admins.isModerator(sample.chatId, reviewer.id))) {
      return "forbidden";
    }
    const now = clock.now();
    if (!repos.samples.setVerdict(sample.id, label, reviewer.id, now)) return "already";

    this.#classifier.learn(sample.chatId, sample.tokens, label, sample.trainedLabel);
    repos.samples.setTrainedLabel(sample.id, label);
    repos.audit.log({
      chatId: sample.chatId,
      at: now,
      actor: "admin",
      actorId: reviewer.id,
      action: label === "spam" ? "verdict_spam" : "verdict_ham",
      targetUserId: sample.userId,
      sampleId: sample.id,
    });

    if (label === "spam") await this.#punish(sample, reviewer);
    else await this.#release(sample, reviewer);
    await this.#closeReport(sample, reviewer, label);
    return "applied";
  }

  /**
   * `/spam` or `/ham` as a reply: finds the sample for that message, or creates one from the
   * replied-to message, then applies the verdict.
   */
  async verdictForMessage(
    message: IncomingMessage,
    reviewer: Reviewer,
    label: Label,
  ): Promise<VerdictResult> {
    const { repos, clock } = this.#deps;
    let sample = repos.samples.latestForMessage(message.chatId, message.messageId);
    if (!sample) {
      const tenure = tenureOf(repos.members.get(message.chatId, message.user.id), clock.now());
      const features = extractFeatures({ ...message, tenure });
      sample = repos.samples.insert({
        chatId: message.chatId,
        userId: message.user.id,
        userName: message.user.name,
        messageId: message.messageId,
        text: message.text,
        tokens: features.tokens,
        pSpam: null,
        confidence: 0,
        signals: [],
        action: "none",
        now: clock.now(),
      });
    }
    // The command handler already checked that the reviewer moderates this chat.
    return this.verdict(sample.id, reviewer, label, { skipAuth: true });
  }

  async #punish(sample: Sample, reviewer: Reviewer): Promise<void> {
    const { api, repos, clock } = this.#deps;
    const base = {
      chatId: sample.chatId,
      actor: "admin" as const,
      actorId: reviewer.id,
      targetUserId: sample.userId,
      sampleId: sample.id,
    };
    if (!includesDelete(sample.action)) {
      try {
        await api.deleteMessage(sample.chatId, sample.messageId);
        repos.audit.log({
          ...base,
          at: clock.now(),
          action: "message_deleted",
          details: { messageId: sample.messageId },
        });
      } catch (error) {
        if (!isSettledError(error)) this.#failed(base, "deleteMessage", error);
      }
    }
    try {
      await api.banChatMember(sample.chatId, sample.userId, { revoke_messages: true });
      repos.audit.log({ ...base, at: clock.now(), action: "user_banned" });
    } catch (error) {
      if (!isSettledError(error)) this.#failed(base, "banChatMember", error);
    }
  }

  async #release(sample: Sample, reviewer: Reviewer): Promise<void> {
    const { api, repos, clock } = this.#deps;
    const base = {
      chatId: sample.chatId,
      actor: "admin" as const,
      actorId: reviewer.id,
      targetUserId: sample.userId,
      sampleId: sample.id,
    };
    try {
      // `sample` is the state before this verdict: an earlier "spam" verdict also banned.
      if (sample.action === "ban" || sample.verdict === "spam") {
        await api.unbanChatMember(sample.chatId, sample.userId, { only_if_banned: true });
        repos.audit.log({ ...base, at: clock.now(), action: "user_unbanned" });
      } else if (sample.action === "mute") {
        await api.restrictChatMember(sample.chatId, sample.userId, UNRESTRICTED);
        repos.audit.log({ ...base, at: clock.now(), action: "user_unmuted" });
      }
    } catch (error) {
      if (!isSettledError(error)) this.#failed(base, "release", error);
    }
  }

  #failed(
    base: { chatId: number; targetUserId: number; sampleId: number },
    method: string,
    error: unknown,
  ): void {
    const { repos, clock, logger } = this.#deps;
    logger.warn({ ...base, method, err: describeError(error) }, "verdict action failed");
    repos.audit.log({
      ...base,
      at: clock.now(),
      actor: "bot",
      action: "action_failed",
      details: { method, error: describeError(error) },
    });
  }

  /** Appends the outcome to the report and removes its buttons. */
  async #closeReport(sample: Sample, reviewer: Reviewer, label: Label): Promise<void> {
    if (sample.reportChatId === null || sample.reportMessageId === null) return;
    const { api, repos, logger } = this.#deps;
    const text = t(repos.chats.settings(sample.chatId).language);
    const who = mentionHtml(reviewer.id, reviewer.name);
    const outcome = label === "spam" ? text.verdictSpam(who) : text.verdictHam(who);
    const header = `${text.reportFrom}: ${mentionHtml(sample.userId, sample.userName)} (<code>${sample.userId}</code>)`;
    const excerpt = sample.text
      ? `\n<blockquote expandable>${escapeHtml(sample.text.slice(0, 400))}</blockquote>`
      : "";
    try {
      await api.editMessageText(
        sample.reportChatId,
        sample.reportMessageId,
        `${outcome}\n${header}${excerpt}`,
        {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          reply_markup: { inline_keyboard: [] },
        },
      );
    } catch (error) {
      if (!isSettledError(error))
        logger.warn({ err: describeError(error) }, "could not update report");
    }
  }
}
