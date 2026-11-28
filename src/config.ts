import { z } from "zod";
import { assertTimeZone } from "./domain/time.ts";

const csvIds = z
  .string()
  .optional()
  .transform((value, ctx) => {
    if (!value?.trim()) return [] as number[];
    const ids = value.split(",").map((s) => Number(s.trim()));
    if (ids.some((id) => !Number.isSafeInteger(id))) {
      ctx.addIssue({ code: "custom", message: "must be a comma-separated list of chat ids" });
      return z.NEVER;
    }
    return ids;
  });

const bool = z
  .enum(["true", "false", "1", "0"])
  .optional()
  .transform((v) => (v === undefined ? undefined : v === "true" || v === "1"));

const EnvSchema = z
  .object({
    BOT_TOKEN: z
      .string({ error: "is required (create a bot with @BotFather)" })
      .regex(/^\d+:[\w-]{30,}$/, "does not look like a Telegram bot token"),
    BOT_MODE: z.enum(["polling", "webhook"]).default("polling"),
    PUBLIC_URL: z
      .url()
      .refine((u) => u.startsWith("https://"), "must be an https:// URL")
      .transform((u) => u.replace(/\/+$/, ""))
      .optional(),
    WEBHOOK_SECRET: z
      .string()
      .regex(/^[A-Za-z0-9_-]{16,256}$/, "must be 16-256 chars of A-Z, a-z, 0-9, _ or -")
      .optional(),
    HOST: z.string().default("0.0.0.0"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_PATH: z.string().default("./data/gatekeeper.db"),
    ALLOWED_CHAT_IDS: csvIds,
    TIMEZONE: z.string().default("Europe/Kyiv"),
    MIN_TRAINING_DOCS: z.coerce.number().int().min(1).default(10),
    CHAT_MODEL_WEIGHT: z.coerce.number().positive().max(100).default(3),
    RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
    INIT_DATA_MAX_AGE_HOURS: z.coerce
      .number()
      .positive()
      .max(24 * 30)
      .default(24),
    THROTTLE: bool,
    SCHEDULER_POLL_MS: z.coerce.number().int().min(200).default(2000),
    LOG_LEVEL: z
      .enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"])
      .default("info"),
  })
  .superRefine((env, ctx) => {
    if (env.BOT_MODE === "webhook") {
      if (!env.PUBLIC_URL) {
        ctx.addIssue({
          code: "custom",
          path: ["PUBLIC_URL"],
          message: "is required in webhook mode",
        });
      }
      if (!env.WEBHOOK_SECRET) {
        ctx.addIssue({
          code: "custom",
          path: ["WEBHOOK_SECRET"],
          message: "is required in webhook mode",
        });
      }
    }
    try {
      assertTimeZone(env.TIMEZONE);
    } catch {
      ctx.addIssue({
        code: "custom",
        path: ["TIMEZONE"],
        message: "is not a valid IANA time zone",
      });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

export interface Config {
  readonly botToken: string;
  readonly mode: "polling" | "webhook";
  /** Public HTTPS base URL: webhook endpoint and Mini App. Null disables the Mini App. */
  readonly publicUrl: string | null;
  readonly webhookSecret: string | null;
  readonly http: { readonly host: string; readonly port: number };
  readonly databasePath: string;
  /** Empty = any group may add the bot. Otherwise the bot leaves other groups. */
  readonly allowedChatIds: readonly number[];
  readonly timeZone: string;
  readonly classifier: { readonly minDocs: number; readonly chatWeight: number };
  readonly retentionMs: number;
  readonly initDataMaxAgeSeconds: number;
  readonly throttle: boolean;
  readonly schedulerPollMs: number;
  readonly logLevel: Env["LOG_LEVEL"];
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/** Validates the environment and returns a typed config, or throws one readable error. */
export function loadConfig(source: Record<string, string | undefined> = process.env): Config {
  // Treat empty strings as "unset" so `FOO=` in .env behaves like a missing variable.
  const cleaned = Object.fromEntries(
    Object.entries(source).filter(([, v]) => v !== undefined && v.trim() !== ""),
  );
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    const lines = parsed.error.issues.map(
      (issue) => `  - ${issue.path.join(".") || "(root)"} ${issue.message}`,
    );
    throw new ConfigError(`Invalid configuration:\n${lines.join("\n")}\nSee .env.example.`);
  }
  const env = parsed.data;
  return {
    botToken: env.BOT_TOKEN,
    mode: env.BOT_MODE,
    publicUrl: env.PUBLIC_URL ?? null,
    webhookSecret: env.WEBHOOK_SECRET ?? null,
    http: { host: env.HOST, port: env.PORT },
    databasePath: env.DATABASE_PATH,
    allowedChatIds: env.ALLOWED_CHAT_IDS,
    timeZone: env.TIMEZONE,
    classifier: { minDocs: env.MIN_TRAINING_DOCS, chatWeight: env.CHAT_MODEL_WEIGHT },
    retentionMs: env.RETENTION_DAYS * 86_400_000,
    initDataMaxAgeSeconds: env.INIT_DATA_MAX_AGE_HOURS * 3600,
    throttle: env.THROTTLE ?? true,
    schedulerPollMs: env.SCHEDULER_POLL_MS,
    logLevel: env.LOG_LEVEL,
  };
}
