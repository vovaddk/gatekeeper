import type { MessageFeatures, Tenure } from "./features.ts";
import type { ChatSettings } from "./settings.ts";

export type Severity = "low" | "medium" | "high";

export type RuleId =
  | "newcomer_link"
  | "invite_link"
  | "mass_mentions"
  | "flood"
  | "channel_forward"
  | "inline_keyboard"
  | "mixed_script"
  | "blocklist"
  | "cross_chat_duplicate"
  | "shouting";

export interface RuleHit {
  readonly rule: RuleId;
  readonly severity: Severity;
  /** Short human-readable reason, shown in reports and the audit log. */
  readonly detail: string;
  /** Some rules demand an action regardless of confidence (flood → mute). */
  readonly forceAction?: "mute";
}

export interface RuleContext {
  readonly features: MessageFeatures;
  readonly tenure: Tenure;
  readonly settings: ChatSettings;
  /** Messages from this member inside the flood window, including this one. */
  readonly recentMessages: number;
  /** Distinct chats in which this exact text was posted by newcomers recently. */
  readonly duplicateChats: number;
}

/** Newcomer = observed join within `newcomerHours`, or among the first 3 messages after joining. */
export function isNewcomer(tenure: Tenure, newcomerHours: number): boolean {
  if (tenure.trusted) return false;
  if (tenure.hoursInChat === null) return false; // was here before the bot: treat as established
  return tenure.hoursInChat < newcomerHours || tenure.messageCount < 3;
}

function domainAllowed(domain: string, allowed: readonly string[]): boolean {
  return allowed.some((a) => domain === a || domain.endsWith(`.${a}`));
}

type Rule = (ctx: RuleContext, newcomer: boolean) => RuleHit | null;

const rules: readonly Rule[] = [
  ({ features, settings }, newcomer) => {
    if (!settings.rules.newcomerLinks || !newcomer || features.urls.length === 0) return null;
    const domains = features.domains.filter(
      (d) => !domainAllowed(d, settings.rules.allowedDomains),
    );
    // Every link points to an allow-listed domain (github.com in a dev chat, say).
    if (features.domains.length > 0 && domains.length === 0) return null;
    // A plain link is common from real newcomers too ("here's my GitHub"); shortened or
    // disguised links are not.
    const sneaky = features.shortenerLinks > 0 || features.hiddenLinks > 0;
    return {
      rule: "newcomer_link",
      severity: sneaky ? "high" : "medium",
      detail: `${sneaky ? "shortened or hidden link" : "link"} from a newcomer (${domains.slice(0, 3).join(", ") || "link"})`,
    };
  },
  ({ features, settings, tenure }, newcomer) => {
    if (!settings.rules.inviteLinks || features.inviteLinks === 0 || tenure.trusted) return null;
    return {
      rule: "invite_link",
      severity: newcomer ? "high" : "medium",
      detail: "Telegram invite link",
    };
  },
  ({ features, settings }) => {
    if (!settings.rules.massMentions || features.mentions < settings.rules.maxMentions) return null;
    return { rule: "mass_mentions", severity: "high", detail: `${features.mentions} mentions` };
  },
  ({ settings, recentMessages }) => {
    if (!settings.rules.flood || recentMessages <= settings.rules.floodMessages) return null;
    return {
      rule: "flood",
      severity: "medium",
      detail: `${recentMessages} messages in ${settings.rules.floodSeconds}s`,
      forceAction: "mute",
    };
  },
  ({ features, settings }, newcomer) => {
    if (!settings.rules.channelForwards || !features.isChannelForward || !newcomer) return null;
    return {
      rule: "channel_forward",
      severity: "medium",
      detail: "channel forward from a newcomer",
    };
  },
  ({ features }, newcomer) => {
    if (!features.hasInlineKeyboard || !newcomer) return null;
    return {
      rule: "inline_keyboard",
      severity: "medium",
      detail: "inline buttons from a newcomer",
    };
  },
  ({ features, settings }) => {
    if (!settings.rules.mixedScripts || features.mixedScriptWords < 2) return null;
    return {
      rule: "mixed_script",
      severity: features.mixedScriptWords >= 4 ? "high" : "medium",
      detail: `${features.mixedScriptWords} words mix Latin and Cyrillic letters`,
    };
  },
  ({ features, settings }) => {
    const list = settings.rules.blocklist;
    if (list.length === 0) return null;
    const text = features.words.join(" ");
    const tokens = new Set(features.tokens);
    const found = list.find(
      (entry) =>
        tokens.has(entry) ||
        tokens.has(`#dom:${entry}`) ||
        (entry.includes(" ")
          ? text.includes(entry)
          : features.words.some((w) => w.startsWith(entry))),
    );
    return found ? { rule: "blocklist", severity: "high", detail: `blocklisted: ${found}` } : null;
  },
  ({ settings, duplicateChats }) => {
    if (!settings.rules.crossChatDuplicates || duplicateChats < 3) return null;
    return {
      rule: "cross_chat_duplicate",
      severity: "high",
      detail: `same text posted in ${duplicateChats} chats`,
    };
  },
  ({ features, settings }) => {
    if (!settings.rules.shouting) return null;
    const caps = features.letters >= 15 && features.capsRatio > 0.7;
    const emoji = features.length >= 10 && features.emojiRatio > 0.5;
    if (!caps && !emoji) return null;
    return {
      rule: "shouting",
      severity: "low",
      detail: caps ? "mostly capital letters" : "mostly emoji",
    };
  },
];

/** Runs every rule and returns the hits, strongest first. Pure. */
export function evaluateRules(ctx: RuleContext): RuleHit[] {
  const newcomer = isNewcomer(ctx.tenure, ctx.settings.newcomerHours);
  const order: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  return rules
    .map((rule) => rule(ctx, newcomer))
    .filter((hit): hit is RuleHit => hit !== null)
    .sort((a, b) => order[a.severity] - order[b.severity]);
}
