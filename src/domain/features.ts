import { capsStats, cleanText, emojiRatio, tokenize } from "./text.ts";

/** How long the sender has been around in this chat, as far as the bot has seen. */
export interface Tenure {
  /** Hours since the observed join; null when the member joined before the bot was there. */
  readonly hoursInChat: number | null;
  /** Messages the bot has seen from this member before the current one. */
  readonly messageCount: number;
  /** Passed the captcha (or was let in by an admin). */
  readonly verified: boolean;
  /** Marked as trusted by an admin. */
  readonly trusted: boolean;
}

/** A subset of a Telegram `MessageEntity`. */
export interface EntityLike {
  readonly type: string;
  readonly offset: number;
  readonly length: number;
  readonly url?: string;
}

export type MediaKind = "none" | "photo" | "video" | "document" | "sticker" | "voice" | "other";

/** Everything the classifier and rules need from one message, decoupled from grammY types. */
export interface MessageInput {
  /** Text or caption. */
  readonly text: string;
  readonly entities: readonly EntityLike[];
  readonly isChannelForward: boolean;
  readonly isForward: boolean;
  /** Message carries an inline keyboard (posted via an inline bot). */
  readonly hasInlineKeyboard: boolean;
  readonly media: MediaKind;
  readonly tenure: Tenure;
}

export interface MessageFeatures {
  /** Canonical word tokens. */
  readonly words: readonly string[];
  /** Classifier features: words, bigrams and `#meta` tokens. Unique. */
  readonly tokens: readonly string[];
  readonly urls: readonly string[];
  /** Registrable domains of the links (`t.me`, `bit.ly`, `example.com`). */
  readonly domains: readonly string[];
  readonly inviteLinks: number;
  readonly shortenerLinks: number;
  /** Links hidden behind other text (`text_link` entities). */
  readonly hiddenLinks: number;
  readonly mentions: number;
  readonly mixedScriptWords: number;
  readonly emojiRatio: number;
  readonly capsRatio: number;
  readonly letters: number;
  readonly hasPhone: boolean;
  readonly hasMoney: boolean;
  readonly isChannelForward: boolean;
  readonly hasInlineKeyboard: boolean;
  readonly length: number;
}

const SCHEME_URL = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
/** Scheme-less links only for TLDs that spam actually uses; "node.js" is not a link. */
const BARE_URL =
  /\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|me|ru|ua|su|info|biz|xyz|top|ly|gl|gd|co|cc|to|app|site|online|link|club|shop|store|live|pro|vip|win|bet|casino|click|space|fun|icu|cn|in)(?:\/[^\s<>"']*)?/gi;
const OBFUSCATED_TME = /\bt\s*[.,]\s*me\s*\/\s*/gi;
const MENTION = /(^|[^\p{L}\p{N}_])@[a-z0-9_]{4,32}\b/giu;
const PHONE = /(?:\+|\b)\d[\d\s().-]{8,}\d\b/;
const MONEY =
  /[$€£₴₽]\s?\d|\d[\d\s.,]*\s?(?:\$|€|₴|₽|usd|usdt|eur|uah|грн|гривень|руб|рублей|долар|доллар|k\$)/i;
const SHORTENERS = new Set([
  "bit.ly",
  "tinyurl.com",
  "goo.gl",
  "cutt.ly",
  "t.ly",
  "is.gd",
  "clck.ru",
  "shorturl.at",
  "rebrand.ly",
  "tiny.cc",
]);

/** `https://sub.example.co.uk/x` → `example.co.uk`-ish: the last two labels (three for co.uk-style). */
export function registrableDomain(url: string): string | null {
  const withScheme = /^[a-z]+:\/\//i.test(url) ? url : `http://${url}`;
  let host: string;
  try {
    host = new URL(withScheme).hostname.toLowerCase();
  } catch {
    return null;
  }
  host = host.replace(/^www\./, "");
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  const secondLevel = labels[labels.length - 2] ?? "";
  const take =
    labels.length >= 3 && ["co", "com", "org", "net", "gov"].includes(secondLevel) ? 3 : 2;
  return labels.slice(-take).join(".");
}

function isInviteLink(url: string): boolean {
  return /(?:t\.me|telegram\.me|telegram\.dog)\/(?:\+|joinchat\/)/i.test(url);
}

function lengthBucket(length: number): string {
  if (length < 20) return "tiny";
  if (length < 80) return "short";
  if (length < 300) return "medium";
  return "long";
}

function tenureTokens(tenure: Tenure): string[] {
  const tokens: string[] = [];
  const h = tenure.hoursInChat;
  tokens.push(
    h === null
      ? "#age:legacy"
      : h < 1
        ? "#age:<1h"
        : h < 24
          ? "#age:<1d"
          : h < 168
            ? "#age:<7d"
            : "#age:7d+",
  );
  const m = tenure.messageCount;
  tokens.push(m === 0 ? "#msgs:first" : m < 10 ? "#msgs:few" : "#msgs:many");
  if (!tenure.verified && h !== null) tokens.push("#unverified");
  return tokens;
}

/** Turns one message into features for the classifier and the rules engine. Pure. */
export function extractFeatures(input: MessageInput): MessageFeatures {
  const raw = cleanText(input.text).replace(OBFUSCATED_TME, "t.me/");
  const lower = raw.toLowerCase();

  const urls = new Set<string>();
  for (const match of lower.matchAll(SCHEME_URL)) urls.add(match[0]);
  for (const match of lower.replace(SCHEME_URL, " ").matchAll(BARE_URL)) urls.add(match[0]);
  let mentions = 0;
  let hiddenLinks = 0;
  for (const entity of input.entities) {
    if (entity.type === "text_link" && entity.url) {
      urls.add(entity.url.toLowerCase());
      const visible = input.text.slice(entity.offset, entity.offset + entity.length).toLowerCase();
      if (!entity.url.toLowerCase().includes(visible.replace(/^https?:\/\//, ""))) hiddenLinks++;
    }
    if (entity.type === "url")
      urls.add(input.text.slice(entity.offset, entity.offset + entity.length).toLowerCase());
    if (entity.type === "text_mention") mentions++;
  }
  mentions += [...lower.matchAll(MENTION)].length;

  const domains = [
    ...new Set([...urls].map(registrableDomain).filter((d): d is string => d !== null)),
  ];
  // Links like t.me/+abc must count once, whatever the regexes matched.
  const urlList = [...urls];
  const inviteLinks = urlList.filter(isInviteLink).length;
  const shortenerLinks = domains.filter((d) => SHORTENERS.has(d)).length;

  const textOnly = lower.replace(SCHEME_URL, " ").replace(BARE_URL, " ").replace(MENTION, "$1 ");
  const { words, mixedScriptWords } = tokenize(textOnly);
  const caps = capsStats(raw);
  const emoji = emojiRatio(raw);
  const hasPhone = PHONE.test(raw);
  const hasMoney = MONEY.test(raw);

  const tokens = new Set<string>(words);
  for (let i = 0; i + 1 < words.length; i++) tokens.add(`${words[i]}_${words[i + 1]}`);
  if (urls.size > 0) tokens.add("#link");
  if (urls.size >= 3) tokens.add("#links:many");
  for (const domain of domains) tokens.add(`#dom:${domain}`);
  if (inviteLinks > 0) tokens.add("#invite");
  if (shortenerLinks > 0) tokens.add("#shortener");
  if (hiddenLinks > 0) tokens.add("#hidden-link");
  if (mentions > 0) tokens.add("#mention");
  if (mentions >= 3) tokens.add("#mentions:many");
  if (input.isChannelForward) tokens.add("#fwd:channel");
  else if (input.isForward) tokens.add("#fwd");
  if (input.hasInlineKeyboard) tokens.add("#kbd");
  if (input.media !== "none") tokens.add(`#media:${input.media}`);
  if (emoji > 0.3) tokens.add("#emoji:many");
  else if (emoji > 0.08) tokens.add("#emoji:some");
  if (caps.letters >= 10 && caps.ratio > 0.6) tokens.add("#caps");
  if (mixedScriptWords > 0) tokens.add("#mixed");
  if (mixedScriptWords >= 3) tokens.add("#mixed:many");
  if (hasPhone) tokens.add("#phone");
  if (hasMoney) tokens.add("#money");
  tokens.add(`#len:${lengthBucket(raw.length)}`);
  for (const token of tenureTokens(input.tenure)) tokens.add(token);

  return {
    words,
    tokens: [...tokens],
    urls: urlList,
    domains,
    inviteLinks,
    shortenerLinks,
    hiddenLinks,
    mentions,
    mixedScriptWords,
    emojiRatio: emoji,
    capsRatio: caps.ratio,
    letters: caps.letters,
    hasPhone,
    hasMoney,
    isChannelForward: input.isChannelForward,
    hasInlineKeyboard: input.hasInlineKeyboard,
    length: raw.length,
  };
}
