import type { InlineKeyboardMarkup } from "grammy/types";
import type { Classification } from "../domain/bayes.ts";
import { MINUTE } from "../domain/clock.ts";
import {
  type Action,
  combineConfidence,
  decideAction,
  harsher,
  includesDelete,
} from "../domain/decision.ts";
import {
  type EntityLike,
  type MediaKind,
  type MessageFeatures,
  type Tenure,
  extractFeatures,
} from "../domain/features.ts";
import { type RuleHit, evaluateRules, isNewcomer } from "../domain/rules.ts";
import type { ChatSettings } from "../domain/settings.ts";
import { textFingerprint } from "../domain/text.ts";
import { utcDay } from "../domain/time.ts";
import { DuplicateTracker, FloodTracker } from "../domain/trackers.ts";
import { tenureOf } from "../db/members.ts";
import type { Sample } from "../db/samples.ts";
import { escapeHtml, mentionHtml, t } from "../i18n.ts";
import type { AdminService } from "./admins.ts";
import type { ClassifierService } from "./classifier.ts";
import { type CoreDeps, MUTED, describeError, isSettledError, untilDate } from "./deps.ts";

/** A group message, already stripped down from the grammY update. */
export interface IncomingMessage {
  readonly chatId: number;
  readonly chatTitle: string;
  readonly messageId: number;
  readonly user: { readonly id: number; readonly name: string; readonly isBot: boolean };
  readonly text: string;
  readonly entities: readonly EntityLike[];
  readonly isChannelForward: boolean;
  readonly isForward: boolean;
  readonly hasInlineKeyboard: boolean;
  readonly media: MediaKind;
  readonly isEdit: boolean;
}

export interface Assessment {
  readonly features: MessageFeatures;
  readonly tenure: Tenure;
  readonly classification: Classification | null;
  readonly hits: readonly RuleHit[];
  readonly confidence: number;
  readonly action: Action;
}

export type ModerationOutcome =
  | { readonly kind: "skipped"; readonly reason: string }
  | { readonly kind: "clean"; readonly assessment: Assessment }
  | { readonly kind: "flagged"; readonly assessment: Assessment; readonly sample: Sample };

const DUPLICATE_WINDOW = 10 * MINUTE;

export function reviewKeyboard(
  sampleId: number,
  lang: ChatSettings["language"],
): InlineKeyboardMarkup {
  const text = t(lang);
  return {
    inline_keyboard: [
      [
        { text: text.buttonSpam, callback_data: `rv:s:${sampleId}` },
        { text: text.buttonHam, callback_data: `rv:h:${sampleId}` },
      ],
    ],
  };
}

export class ModerationService {
  readonly #deps: CoreDeps;
  readonly #admins: AdminService;
  readonly #classifier: ClassifierService;
  readonly #flood = new FloodTracker();
  readonly #duplicates = new DuplicateTracker();

  constructor(deps: CoreDeps, admins: AdminService, classifier: ClassifierService) {
    this.#deps = deps;
    this.#admins = admins;
    this.#classifier = classifier;
  }

  /** Scores a message without side effects (used by /check and by `handle`). */
  assess(
    message: IncomingMessage,
    tenure: Tenure,
    settings: ChatSettings,
    signals: { recentMessages: number; duplicateChats: number },
    features: MessageFeatures = extractFeatures({ ...message, tenure }),
  ): Assessment {
    const classification = this.#classifier.classify(message.chatId, features.tokens, settings);
    const hits = evaluateRules({ features, tenure, settings, ...signals });
    const confidence = combineConfidence(classification?.pSpam ?? null, hits);
    return {
      features,
      tenure,
      classification,
      hits,
      confidence,
      action: decideAction(confidence, settings.thresholds, hits),
    };
  }

  /** The whole pipeline for one group message: score, act, report, audit. */
  async handle(message: IncomingMessage): Promise<ModerationOutcome> {
    const { repos, clock } = this.#deps;
    const now = clock.now();
    if (message.user.isBot) return { kind: "skipped", reason: "bot" };
    const chat = repos.chats.get(message.chatId);
    if (!chat?.active) return { kind: "skipped", reason: "inactive chat" };
    const settings = chat.settings;

    if (!message.isEdit) repos.counters.incrementMessages(message.chatId, utcDay(now));
    const tenure = message.isEdit
      ? tenureOf(repos.members.get(message.chatId, message.user.id), now)
      : repos.members.recordMessage(message.chatId, message.user.id, now);
    if (tenure.trusted) return { kind: "skipped", reason: "trusted" };
    if (await this.#admins.isModerator(message.chatId, message.user.id)) {
      return { kind: "skipped", reason: "moderator" };
    }

    const recentMessages = message.isEdit
      ? 1
      : this.#flood.hit(
          `${message.chatId}:${message.user.id}`,
          now,
          settings.rules.floodSeconds * 1000,
        );
    const newcomer = isNewcomer(tenure, settings.newcomerHours);
    let duplicateChats = 1;
    const features = extractFeatures({ ...message, tenure });
    if (newcomer && features.words.length >= 4) {
      duplicateChats = this.#duplicates.record(
        textFingerprint(features.words),
        message.chatId,
        now,
        DUPLICATE_WINDOW,
      );
    }

    const assessment = this.assess(
      message,
      tenure,
      settings,
      { recentMessages, duplicateChats },
      features,
    );
    if (assessment.action === "none") {
      this.#maybeLearnHam(message, assessment, settings);
      return { kind: "clean", assessment };
    }
    const sample = repos.samples.insert({
      chatId: message.chatId,
      userId: message.user.id,
      userName: message.user.name,
      messageId: message.messageId,
      text: message.text,
      tokens: assessment.features.tokens,
      pSpam: assessment.classification?.pSpam ?? null,
      confidence: assessment.confidence,
      signals: assessment.hits,
      action: assessment.action,
      now,
    });
    const performed = await this.#enforce(message, assessment.action, settings, sample.id);
    await this.#report(message, sample, performed, settings, chat.title);
    return { kind: "flagged", assessment, sample };
  }

  /**
   * Established members' clean messages teach the chat's model what normal talk looks like.
   * Sampled (1 in 5) so a chatty member doesn't drown the spam examples.
   */
  #maybeLearnHam(message: IncomingMessage, a: Assessment, settings: ChatSettings): void {
    if (!settings.classifier.enabled || !settings.classifier.learnFromTrusted || message.isEdit)
      return;
    const established =
      (a.tenure.hoursInChat === null || a.tenure.hoursInChat >= 24 * 7) &&
      a.tenure.messageCount >= 20;
    const confidentlyClean = a.hits.length === 0 && (a.classification?.pSpam ?? 0) < 0.2;
    if (
      established &&
      confidentlyClean &&
      message.messageId % 5 === 0 &&
      a.features.words.length >= 3
    ) {
      this.#classifier.learnHamLocally(message.chatId, a.features.tokens);
    }
  }

  /** Carries out the action; returns what actually happened (an action can fail for lack of rights). */
  async #enforce(
    message: IncomingMessage,
    action: Action,
    settings: ChatSettings,
    sampleId: number,
  ): Promise<Action> {
    const { api, repos, clock } = this.#deps;
    const base = {
      chatId: message.chatId,
      actor: "bot" as const,
      targetUserId: message.user.id,
      sampleId,
    };
    let performed: Action = "report";
    if (includesDelete(action)) {
      try {
        await api.deleteMessage(message.chatId, message.messageId);
        performed = "delete";
        repos.audit.log({
          ...base,
          at: clock.now(),
          action: "message_deleted",
          details: { messageId: message.messageId },
        });
      } catch (error) {
        if (isSettledError(error)) performed = "delete";
        else this.#failed(base, "deleteMessage", error);
      }
    }
    if (action === "mute") {
      try {
        await api.restrictChatMember(message.chatId, message.user.id, MUTED, {
          until_date: untilDate(clock.now(), settings.muteMinutes * MINUTE),
        });
        performed = harsher(performed, "mute");
        repos.audit.log({
          ...base,
          at: clock.now(),
          action: "user_muted",
          details: { minutes: settings.muteMinutes },
        });
      } catch (error) {
        this.#failed(base, "restrictChatMember", error);
      }
    }
    if (action === "ban") {
      try {
        await api.banChatMember(message.chatId, message.user.id, { revoke_messages: true });
        performed = harsher(performed, "ban");
        repos.audit.log({ ...base, at: clock.now(), action: "user_banned" });
      } catch (error) {
        this.#failed(base, "banChatMember", error);
      }
    }
    return performed;
  }

  #failed(
    base: { chatId: number; targetUserId: number; sampleId: number },
    method: string,
    error: unknown,
  ): void {
    const { repos, clock, logger } = this.#deps;
    logger.warn({ ...base, method, err: describeError(error) }, "moderation action failed");
    repos.audit.log({
      ...base,
      at: clock.now(),
      actor: "bot",
      action: "action_failed",
      details: { method, error: describeError(error) },
    });
  }

  async #report(
    message: IncomingMessage,
    sample: Sample,
    performed: Action,
    settings: ChatSettings,
    chatTitle: string,
  ): Promise<void> {
    const { api, repos, clock, logger } = this.#deps;
    const text = t(settings.language);
    const target = settings.logChatId ?? message.chatId;
    const percent = Math.round(sample.confidence * 100);
    const signals = [
      ...sample.signals.map((hit) => escapeHtml(hit.detail)),
      sample.pSpam === null
        ? text.reportClassifierNotReady
        : text.reportClassifier(Math.round(sample.pSpam * 100)),
    ];
    const excerpt = message.text.length > 400 ? `${message.text.slice(0, 400)}…` : message.text;
    const lines = [
      text.reportTitle(percent),
      `${text.reportFrom}: ${mentionHtml(message.user.id, message.user.name)} (<code>${message.user.id}</code>)`,
      ...(target !== message.chatId ? [`${text.reportChat}: ${escapeHtml(chatTitle)}`] : []),
      `${text.reportAction}: ${text.actionLabels[performed]}`,
      `${text.reportSignals}: ${signals.join(" · ")}`,
      ...(excerpt
        ? [`${text.reportText}:`, `<blockquote expandable>${escapeHtml(excerpt)}</blockquote>`]
        : []),
    ];
    const deleted = includesDelete(performed);
    try {
      const sent = await api.sendMessage(target, lines.join("\n"), {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: reviewKeyboard(sample.id, settings.language),
        ...(target === message.chatId && !deleted
          ? {
              reply_parameters: {
                message_id: message.messageId,
                allow_sending_without_reply: true,
              },
            }
          : {}),
      });
      repos.samples.setReport(sample.id, target, sent.message_id);
      repos.audit.log({
        chatId: message.chatId,
        at: clock.now(),
        actor: "bot",
        action: "reported",
        targetUserId: message.user.id,
        sampleId: sample.id,
        details: {
          confidence: Number(sample.confidence.toFixed(4)),
          pSpam: sample.pSpam === null ? null : Number(sample.pSpam.toFixed(4)),
          action: performed,
          rules: sample.signals.map((hit) => hit.rule),
        },
      });
    } catch (error) {
      logger.warn({ chatId: message.chatId, err: describeError(error) }, "report failed");
      this.#failed(
        { chatId: message.chatId, targetUserId: message.user.id, sampleId: sample.id },
        "sendMessage",
        error,
      );
    }
  }
}
