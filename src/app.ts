import { autoRetry } from "@grammyjs/auto-retry";
import { apiThrottler } from "@grammyjs/transformer-throttler";
import { Bot, type Transformer, webhookCallback } from "grammy";
import type { BotFullInfo } from "grammy/types";
import { type Logger, pino } from "pino";
import { registerHandlers } from "./bot/handlers.ts";
import type { Config } from "./config.ts";
import { type Clock, systemClock } from "./domain/clock.ts";
import type { Rng } from "./domain/random.ts";
import { AuditRepo, CountersRepo } from "./db/audit.ts";
import { ChatsRepo } from "./db/chats.ts";
import type { Db } from "./db/database.ts";
import { JobsRepo } from "./db/jobs.ts";
import { MembersRepo } from "./db/members.ts";
import { ModelStore } from "./db/model-store.ts";
import { SamplesRepo } from "./db/samples.ts";
import { VerificationsRepo } from "./db/verifications.ts";
import type { CoreDeps } from "./services/deps.ts";
import { type Services, createServices } from "./services/index.ts";
import { createWebApp } from "./web/app.ts";

export const WEBHOOK_PATH = "/telegram/webhook";

/** Update types the bot needs. `chat_member` must be requested explicitly. */
export const ALLOWED_UPDATES = [
  "message",
  "edited_message",
  "callback_query",
  "chat_member",
  "my_chat_member",
] as const;

export interface AppOptions {
  readonly config: Config;
  readonly db: Db;
  readonly botInfo: BotFullInfo;
  readonly clock?: Clock;
  readonly rng?: Rng;
  readonly logger?: Logger;
  /**
   * Installed first, i.e. closest to the network. Tests put a fake Telegram here; the throttler
   * and auto-retry then wrap it exactly as they wrap the real API in production.
   */
  readonly transformers?: readonly Transformer[];
}

export interface App {
  readonly bot: Bot;
  readonly deps: CoreDeps;
  readonly services: Services;
  readonly web: ReturnType<typeof createWebApp>;
}

export function createLogger(level: Config["logLevel"]): Logger {
  return pino({
    level,
    redact: {
      paths: ["botToken", "*.botToken", "token", "*.token", "config.botToken"],
      censor: "[redacted]",
    },
  });
}

/** The composition root shared by `main.ts`, the tests and the demo script. */
export function createApp(options: AppOptions): App {
  const { config, db } = options;
  const logger = options.logger ?? createLogger(config.logLevel);
  const bot = new Bot(config.botToken, { botInfo: options.botInfo });

  for (const transformer of options.transformers ?? []) bot.api.config.use(transformer);
  // Outgoing flood control: queue calls within Telegram's limits (global, per chat, per group)…
  if (config.throttle) bot.api.config.use(apiThrottler());
  // …and still honour any 429 `retry_after` Telegram sends (installed last = outermost, so a
  // retried call goes through the throttler queue again).
  bot.api.config.use(autoRetry({ maxRetryAttempts: 5, maxDelaySeconds: 120 }));

  const deps: CoreDeps = {
    config,
    db,
    api: bot.api,
    clock: options.clock ?? systemClock,
    rng: options.rng ?? Math.random,
    logger,
    me: { id: options.botInfo.id, username: options.botInfo.username ?? "gatekeeper_bot" },
    repos: {
      chats: new ChatsRepo(db),
      members: new MembersRepo(db),
      verifications: new VerificationsRepo(db),
      jobs: new JobsRepo(db),
      model: new ModelStore(db),
      samples: new SamplesRepo(db),
      audit: new AuditRepo(db),
      counters: new CountersRepo(db),
    },
  };
  const services = createServices(deps);
  registerHandlers(bot, deps, services);
  bot.catch((error) => {
    logger.error(
      {
        updateId: error.ctx.update.update_id,
        err: error.error instanceof Error ? error.error.message : String(error.error),
      },
      "update handler failed",
    );
  });

  const web = createWebApp(deps, services, {
    webhookPath: WEBHOOK_PATH,
    ...(config.mode === "webhook" && config.webhookSecret
      ? { webhook: webhookCallback(bot, "hono", { secretToken: config.webhookSecret }) }
      : {}),
  });
  return { bot, deps, services, web };
}
