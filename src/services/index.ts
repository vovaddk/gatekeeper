import { AdminService } from "./admins.ts";
import { ChatLifecycleService } from "./chat-lifecycle.ts";
import { ClassifierService } from "./classifier.ts";
import { type CoreDeps, isSettledError } from "./deps.ts";
import { ModerationService } from "./moderation.ts";
import { ReviewService } from "./review.ts";
import { Scheduler } from "./scheduler.ts";
import { StatsService } from "./stats.ts";
import { VerificationService } from "./verification.ts";

export interface Services {
  readonly admins: AdminService;
  readonly classifier: ClassifierService;
  readonly moderation: ModerationService;
  readonly review: ReviewService;
  readonly verification: VerificationService;
  readonly stats: StatsService;
  readonly lifecycle: ChatLifecycleService;
  readonly scheduler: Scheduler;
}

export function createServices(deps: CoreDeps): Services {
  const admins = new AdminService(deps);
  const classifier = new ClassifierService(deps);
  const stats = new StatsService(deps);
  const verification = new VerificationService(deps, admins);
  const scheduler = new Scheduler(deps, {
    "captcha.timeout": (job) => verification.onTimeout(Number(job.payload.verificationId)),
    "message.delete": async (job) => {
      try {
        await deps.api.deleteMessage(Number(job.chatId), Number(job.payload.messageId));
      } catch (error) {
        if (!isSettledError(error)) throw error;
      }
    },
    "stats.weekly": (job) => stats.sendWeekly(Number(job.chatId)),
    "maintenance.daily": () => {
      stats.maintenance();
      return Promise.resolve();
    },
  });
  return {
    admins,
    classifier,
    moderation: new ModerationService(deps, admins, classifier),
    review: new ReviewService(deps, admins, classifier),
    verification,
    stats,
    lifecycle: new ChatLifecycleService(deps, admins, stats),
    scheduler,
  };
}
