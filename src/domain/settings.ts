import { z } from "zod";

/** Confidence threshold in [0, 1], or null to disable that action. */
const threshold = z.number().min(0).max(1).nullable();

const domain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/, "must be a domain like github.com");

export const ChatSettingsSchema = z
  .object({
    language: z.enum(["en", "uk"]),
    captcha: z.object({
      enabled: z.boolean(),
      mode: z.enum(["button", "emoji", "math"]),
      timeoutSeconds: z.number().int().min(30).max(900),
      maxAttempts: z.number().int().min(1).max(5),
    }),
    classifier: z.object({
      enabled: z.boolean(),
      /** Mix the global model (trained by every chat's admins) into this chat's model. */
      useGlobalModel: z.boolean(),
      /** Learn "not spam" from established members' messages (sampled). */
      learnFromTrusted: z.boolean(),
    }),
    thresholds: z.object({
      report: threshold,
      delete: threshold,
      mute: threshold,
      ban: threshold,
    }),
    rules: z.object({
      newcomerLinks: z.boolean(),
      inviteLinks: z.boolean(),
      massMentions: z.boolean(),
      maxMentions: z.number().int().min(2).max(50),
      flood: z.boolean(),
      floodMessages: z.number().int().min(2).max(50),
      floodSeconds: z.number().int().min(2).max(300),
      channelForwards: z.boolean(),
      mixedScripts: z.boolean(),
      crossChatDuplicates: z.boolean(),
      shouting: z.boolean(),
      blocklist: z.array(z.string().trim().toLowerCase().min(2).max(64)).max(200),
      allowedDomains: z.array(domain).max(100),
    }),
    /** A member counts as a newcomer for this many hours after joining (and for their first messages). */
    newcomerHours: z
      .number()
      .int()
      .min(1)
      .max(24 * 30),
    muteMinutes: z
      .number()
      .int()
      .min(1)
      .max(60 * 24 * 7),
    /** Where reports and weekly stats go; null = the group itself. */
    logChatId: z.number().int().negative().nullable(),
    weeklyStats: z.boolean(),
    deleteServiceMessages: z.boolean(),
  })
  .superRefine((s, ctx) => {
    const order = ["report", "delete", "mute", "ban"] as const;
    let previous: { name: string; value: number } | null = null;
    for (const name of order) {
      const value = s.thresholds[name];
      if (value === null) continue;
      if (previous && value < previous.value) {
        ctx.addIssue({
          code: "custom",
          path: ["thresholds", name],
          message: `must be ≥ the ${previous.name} threshold (${previous.value})`,
        });
      }
      previous = { name, value };
    }
  });

export type ChatSettings = z.infer<typeof ChatSettingsSchema>;

export const DEFAULT_SETTINGS: ChatSettings = {
  language: "en",
  captcha: { enabled: true, mode: "emoji", timeoutSeconds: 120, maxAttempts: 2 },
  classifier: { enabled: true, useGlobalModel: true, learnFromTrusted: true },
  thresholds: { report: 0.5, delete: 0.8, mute: 0.92, ban: 0.985 },
  rules: {
    newcomerLinks: true,
    inviteLinks: true,
    massMentions: true,
    maxMentions: 5,
    flood: true,
    floodMessages: 6,
    floodSeconds: 10,
    channelForwards: true,
    mixedScripts: true,
    crossChatDuplicates: true,
    shouting: true,
    blocklist: [],
    allowedDomains: [],
  },
  newcomerHours: 24,
  muteMinutes: 60,
  logChatId: null,
  weeklyStats: true,
  deleteServiceMessages: true,
};

type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;
export type ChatSettingsPatch = DeepPartial<ChatSettings>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deep-merges plain objects; arrays and scalars in `patch` replace the base value. */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch))
    return (patch === undefined ? base : patch) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || !(key in base)) continue; // unknown keys are dropped
    out[key] = deepMerge(base[key], value);
  }
  return out as T;
}

/**
 * Reads stored settings JSON. Values that no longer validate (e.g. after a schema change) fall
 * back to defaults instead of breaking the chat.
 */
export function parseStoredSettings(json: string): ChatSettings {
  let stored: unknown;
  try {
    stored = JSON.parse(json);
  } catch {
    return DEFAULT_SETTINGS;
  }
  const merged = deepMerge(DEFAULT_SETTINGS, stored);
  const parsed = ChatSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

export type SettingsResult =
  | { readonly ok: true; readonly settings: ChatSettings }
  | { readonly ok: false; readonly errors: readonly { path: string; message: string }[] };

/** Applies a patch from the Mini App or a command and validates the result. */
export function applySettingsPatch(current: ChatSettings, patch: unknown): SettingsResult {
  if (!isPlainObject(patch)) {
    return { ok: false, errors: [{ path: "", message: "must be a JSON object" }] };
  }
  const parsed = ChatSettingsSchema.safeParse(deepMerge(current, patch));
  if (parsed.success) return { ok: true, settings: parsed.data };
  return {
    ok: false,
    errors: parsed.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  };
}

/** Dotted paths whose values differ, for the audit log ("captcha.mode", "thresholds.ban"). */
export function diffSettings(before: unknown, after: unknown, prefix = ""): string[] {
  if (isPlainObject(before) && isPlainObject(after)) {
    return Object.keys(after).flatMap((key) =>
      diffSettings(before[key], after[key], prefix ? `${prefix}.${key}` : key),
    );
  }
  return JSON.stringify(before) === JSON.stringify(after) ? [] : [prefix];
}
