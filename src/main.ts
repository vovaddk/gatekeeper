import { autoRetry } from "@grammyjs/auto-retry";
import { type RunnerHandle, run } from "@grammyjs/runner";
import { serve } from "@hono/node-server";
import { Api, GrammyError } from "grammy";
import type { BotCommand } from "grammy/types";
import { ALLOWED_UPDATES, WEBHOOK_PATH, createApp, createLogger } from "./app.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { migrate, openDatabase } from "./db/database.ts";

const ADMIN_COMMANDS: Record<"en" | "uk", BotCommand[]> = {
  en: [
    { command: "settings", description: "Open the settings Mini App" },
    { command: "stats", description: "Activity of the last 7 days" },
    { command: "spam", description: "Reply: delete, ban and train the filter" },
    { command: "ham", description: "Reply: not spam, train the filter" },
    { command: "check", description: "Reply: explain the spam score" },
    { command: "trust", description: "Reply: exempt a member from the filters" },
    { command: "untrust", description: "Reply: remove the exemption" },
    { command: "audit", description: "The last actions" },
    { command: "help", description: "What the bot does" },
  ],
  uk: [
    { command: "settings", description: "Відкрити налаштування (Mini App)" },
    { command: "stats", description: "Активність за 7 днів" },
    { command: "spam", description: "У відповідь: видалити, забанити, навчити фільтр" },
    { command: "ham", description: "У відповідь: не спам, навчити фільтр" },
    { command: "check", description: "У відповідь: пояснити оцінку спаму" },
    { command: "trust", description: "У відповідь: звільнити від фільтрів" },
    { command: "untrust", description: "У відповідь: скасувати звільнення" },
    { command: "audit", description: "Останні дії" },
    { command: "help", description: "Що вміє бот" },
  ],
};

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const db = openDatabase(config.databasePath);
  const applied = migrate(db);
  if (applied.length > 0) logger.info({ applied }, "migrations applied");

  const probe = new Api(config.botToken);
  probe.config.use(autoRetry());
  const botInfo = await probe.getMe();
  const app = createApp({ config, db, botInfo, logger });
  const { bot, services } = app;

  for (const lang of ["en", "uk"] as const) {
    await bot.api.setMyCommands(ADMIN_COMMANDS[lang], {
      scope: { type: "all_chat_administrators" },
      ...(lang === "uk" ? { language_code: "uk" } : {}),
    });
  }
  await bot.api.setMyCommands(
    [
      { command: "settings", description: "Configure your groups" },
      { command: "help", description: "What the bot does" },
    ],
    { scope: { type: "all_private_chats" } },
  );

  // Recurring jobs are idempotent (dedupe keys), so this is safe on every start.
  services.stats.scheduleMaintenance();
  for (const chat of app.deps.repos.chats.listActive()) services.stats.scheduleWeekly(chat.id);
  services.scheduler.start(config.schedulerPollMs);

  const server = serve({
    fetch: app.web.fetch,
    hostname: config.http.host,
    port: config.http.port,
  });
  logger.info({ host: config.http.host, port: config.http.port }, "http server listening");

  let runner: RunnerHandle | null = null;
  if (config.mode === "webhook" && config.publicUrl && config.webhookSecret) {
    await bot.api.setWebhook(`${config.publicUrl}${WEBHOOK_PATH}`, {
      secret_token: config.webhookSecret,
      allowed_updates: [...ALLOWED_UPDATES],
      max_connections: 40,
    });
    logger.info({ bot: botInfo.username }, "webhook mode");
  } else {
    await bot.api.deleteWebhook();
    runner = run(bot, {
      runner: { fetch: { allowed_updates: [...ALLOWED_UPDATES] } },
      sink: { concurrency: 50 },
    });
    logger.info({ bot: botInfo.username }, "long polling");
  }

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ signal }, "shutting down");
    if (runner?.isRunning()) await runner.stop();
    await services.scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(error.message);
  } else if (error instanceof GrammyError && error.error_code === 401) {
    console.error(
      "Telegram rejected BOT_TOKEN (401 Unauthorized). Check the token from @BotFather.",
    );
  } else {
    console.error(error);
  }
  process.exit(1);
});
