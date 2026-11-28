import { DAY } from "../domain/clock.ts";
import { nextWeeklySlot, utcDay } from "../domain/time.ts";
import { GLOBAL_SCOPE } from "../db/model-store.ts";
import { type WeeklyStatsView, escapeHtml, t } from "../i18n.ts";
import { type CoreDeps, describeError, isForbiddenError } from "./deps.ts";

/** Monday 09:00 in the configured time zone. */
const REPORT_WEEKDAY = 1;
const REPORT_HOUR = 9;

export class StatsService {
  readonly #deps: CoreDeps;

  constructor(deps: CoreDeps) {
    this.#deps = deps;
  }

  /** Activity of the last `days` days, from the audit log and counters. */
  collect(chatId: number, days: number): WeeklyStatsView {
    const { repos, clock } = this.#deps;
    const until = clock.now();
    const since = until - days * DAY;
    const counts = repos.audit.countByAction(chatId, since, until);
    const n = (key: keyof typeof counts) => counts[key] ?? 0;
    const chatTotals = repos.model.totals(chatId);
    return {
      title: repos.chats.get(chatId)?.title ?? String(chatId),
      days,
      messages: repos.counters.messagesBetween(chatId, utcDay(since), utcDay(until + DAY)),
      joins: n("captcha_started") + n("captcha_skipped"),
      passed: n("captcha_passed"),
      failed: n("captcha_failed") + n("captcha_expired"),
      deleted: n("message_deleted"),
      muted: n("user_muted"),
      banned: n("user_banned"),
      reported: n("reported"),
      verdictSpam: n("verdict_spam"),
      verdictHam: n("verdict_ham"),
      topRules: repos.audit.topRules(chatId, since, until, 3),
      modelDocs: { spam: chatTotals.spamDocs, ham: chatTotals.hamDocs },
    };
  }

  render(chatId: number, days: number): string {
    const view = this.collect(chatId, days);
    const lang = this.#deps.repos.chats.settings(chatId).language;
    return t(lang).weeklyStats({ ...view, title: escapeHtml(view.title) });
  }

  /** Idempotent: one weekly job per chat and slot. */
  scheduleWeekly(chatId: number): void {
    const { repos, clock, config } = this.#deps;
    const runAt = nextWeeklySlot(clock.now(), config.timeZone, REPORT_WEEKDAY, REPORT_HOUR);
    repos.jobs.enqueue(
      { type: "stats.weekly", chatId, runAt, dedupeKey: `stats:${chatId}:${runAt}` },
      clock.now(),
    );
  }

  /** Job handler: send the report (if enabled), then schedule next week's. */
  async sendWeekly(chatId: number): Promise<void> {
    const { repos, api, logger } = this.#deps;
    const chat = repos.chats.get(chatId);
    if (!chat?.active) return;
    if (chat.settings.weeklyStats) {
      try {
        await api.sendMessage(chat.settings.logChatId ?? chatId, this.render(chatId, 7), {
          parse_mode: "HTML",
        });
      } catch (error) {
        if (!isForbiddenError(error)) throw error;
        logger.info(
          { chatId, err: describeError(error) },
          "weekly stats not delivered (forbidden)",
        );
      }
    }
    this.scheduleWeekly(chatId);
  }

  /** Daily housekeeping: forget old message texts; reschedule for tomorrow. */
  maintenance(): void {
    const { repos, clock, config, logger } = this.#deps;
    const purged = repos.samples.purgeTextBefore(clock.now() - config.retentionMs);
    if (purged > 0) logger.info({ purged }, "purged old message texts");
    this.scheduleMaintenance();
  }

  scheduleMaintenance(): void {
    const { repos, clock } = this.#deps;
    const tomorrow = utcDay(clock.now() + DAY);
    repos.jobs.enqueue(
      {
        type: "maintenance.daily",
        chatId: null,
        runAt: Date.parse(`${tomorrow}T03:00:00Z`),
        dedupeKey: `maintenance:${tomorrow}`,
      },
      clock.now(),
    );
  }

  modelSummary(chatId: number): {
    chat: { spam: number; ham: number };
    global: { spam: number; ham: number };
  } {
    const chat = this.#deps.repos.model.totals(chatId);
    const global = this.#deps.repos.model.totals(GLOBAL_SCOPE);
    return {
      chat: { spam: chat.spamDocs, ham: chat.hamDocs },
      global: { spam: global.spamDocs, ham: global.hamDocs },
    };
  }
}
