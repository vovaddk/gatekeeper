import { describe, expect, it } from "vitest";
import { combineConfidence, decideAction } from "../../src/domain/decision.ts";
import { type MessageInput, type Tenure, extractFeatures } from "../../src/domain/features.ts";
import { type RuleContext, evaluateRules, isNewcomer } from "../../src/domain/rules.ts";
import { type ChatSettings, DEFAULT_SETTINGS } from "../../src/domain/settings.ts";

const NEWCOMER: Tenure = { hoursInChat: 0.5, messageCount: 0, verified: true, trusted: false };
const REGULAR: Tenure = { hoursInChat: null, messageCount: 300, verified: true, trusted: false };

function hits(
  text: string,
  options: {
    tenure?: Tenure;
    input?: Partial<MessageInput>;
    settings?: Partial<ChatSettings>;
    rules?: Partial<ChatSettings["rules"]>;
    ctx?: Partial<RuleContext>;
  } = {},
) {
  const tenure = options.tenure ?? NEWCOMER;
  const settings: ChatSettings = {
    ...DEFAULT_SETTINGS,
    ...options.settings,
    rules: { ...DEFAULT_SETTINGS.rules, ...options.rules },
  };
  const features = extractFeatures({
    text,
    entities: [],
    isChannelForward: false,
    isForward: false,
    hasInlineKeyboard: false,
    media: "none",
    tenure,
    ...options.input,
  });
  return evaluateRules({
    features,
    tenure,
    settings,
    recentMessages: 1,
    duplicateChats: 1,
    ...options.ctx,
  });
}

const ids = (list: ReturnType<typeof hits>) => list.map((h) => h.rule);

describe("rules engine", () => {
  it("knows who is a newcomer", () => {
    expect(isNewcomer(NEWCOMER, 24)).toBe(true);
    expect(isNewcomer({ ...NEWCOMER, hoursInChat: 30, messageCount: 1 }, 24)).toBe(true); // first messages
    expect(isNewcomer({ ...NEWCOMER, hoursInChat: 30, messageCount: 5 }, 24)).toBe(false);
    expect(isNewcomer(REGULAR, 24)).toBe(false); // was here before the bot
    expect(isNewcomer({ ...NEWCOMER, trusted: true }, 24)).toBe(false);
  });

  it("flags links from newcomers: plain = medium, shortened/hidden = high", () => {
    expect(hits("my blog https://example.com")[0]).toMatchObject({
      rule: "newcomer_link",
      severity: "medium",
    });
    expect(hits("go bit.ly/abc")[0]).toMatchObject({ rule: "newcomer_link", severity: "high" });
    expect(ids(hits("my blog https://example.com", { tenure: REGULAR }))).toEqual([]);
  });

  it("skips allow-listed domains (subdomains included)", () => {
    expect(
      ids(hits("see https://gist.github.com/x", { rules: { allowedDomains: ["github.com"] } })),
    ).toEqual([]);
    expect(
      ids(hits("see https://example.com", { rules: { allowedDomains: ["github.com"] } })),
    ).toContain("newcomer_link");
  });

  it("flags invite links even from regulars, harder from newcomers", () => {
    expect(hits("join t.me/+abcDEF123", { tenure: REGULAR })[0]).toMatchObject({
      rule: "invite_link",
      severity: "medium",
    });
    expect(hits("join t.me/+abcDEF123").find((h) => h.rule === "invite_link")?.severity).toBe(
      "high",
    );
  });

  it("flags mass mentions at the configured count", () => {
    const text = "@aaaa1 @bbbb2 @cccc3 @dddd4 @eeee5 look";
    expect(ids(hits(text, { tenure: REGULAR }))).toContain("mass_mentions");
    expect(ids(hits(text, { tenure: REGULAR, rules: { maxMentions: 6 } }))).not.toContain(
      "mass_mentions",
    );
  });

  it("forces a mute on flood", () => {
    const flood = hits("hi", { tenure: REGULAR, ctx: { recentMessages: 7 } });
    expect(flood[0]).toMatchObject({ rule: "flood", forceAction: "mute" });
    expect(ids(hits("hi", { tenure: REGULAR, ctx: { recentMessages: 6 } }))).toEqual([]);
  });

  it("flags obfuscated words, blocklisted words and cross-chat duplicates", () => {
    expect(hits("зaрaбoтoк для вcex, пишіть", { tenure: REGULAR })[0]).toMatchObject({
      rule: "mixed_script",
    });
    expect(
      ids(hits("selling cheap accounts", { tenure: REGULAR, rules: { blocklist: ["account"] } })),
    ).toContain("blocklist");
    expect(ids(hits("same old text here again", { ctx: { duplicateChats: 3 } }))).toContain(
      "cross_chat_duplicate",
    );
  });

  it("flags channel forwards and inline keyboards from newcomers only", () => {
    expect(ids(hits("news", { input: { isChannelForward: true } }))).toContain("channel_forward");
    expect(ids(hits("news", { tenure: REGULAR, input: { isChannelForward: true } }))).toEqual([]);
    expect(ids(hits("press", { input: { hasInlineKeyboard: true } }))).toContain("inline_keyboard");
  });

  it("respects disabled rules", () => {
    expect(ids(hits("go bit.ly/abc", { rules: { newcomerLinks: false } }))).toEqual([]);
    expect(
      ids(hits("ВСІМ ПРИВІТ ХТО ХОЧЕ ЗАРОБИТИ", { tenure: REGULAR, rules: { shouting: false } })),
    ).toEqual([]);
    expect(ids(hits("ВСІМ ПРИВІТ ХТО ХОЧЕ ЗАРОБИТИ", { tenure: REGULAR }))).toEqual(["shouting"]);
  });
});

describe("decision policy", () => {
  it("combines evidence with a noisy-OR", () => {
    expect(combineConfidence(null, [])).toBe(0);
    expect(combineConfidence(0.6, [])).toBeCloseTo(0.6);
    const medium = { rule: "channel_forward", severity: "medium", detail: "" } as const;
    expect(combineConfidence(0.6, [medium])).toBeCloseTo(0.8);
    expect(combineConfidence(null, [medium, medium])).toBeCloseTo(0.75);
  });

  it("never bans on the classifier alone", () => {
    const high = { rule: "newcomer_link", severity: "high", detail: "" } as const;
    const sure = combineConfidence(0.99999, []);
    expect(sure).toBeCloseTo(0.95);
    expect(decideAction(sure, DEFAULT_SETTINGS.thresholds)).toBe("mute");
    expect(decideAction(combineConfidence(0.99999, [high]), DEFAULT_SETTINGS.thresholds)).toBe(
      "ban",
    );
  });

  it("picks the harshest action whose threshold is reached", () => {
    const t = DEFAULT_SETTINGS.thresholds;
    expect(decideAction(0.3, t)).toBe("none");
    expect(decideAction(0.5, t)).toBe("report");
    expect(decideAction(0.85, t)).toBe("delete");
    expect(decideAction(0.95, t)).toBe("mute");
    expect(decideAction(0.99, t)).toBe("ban");
    expect(decideAction(0.99, { ...t, ban: null })).toBe("mute");
  });

  it("lets a rule force an action above the threshold result", () => {
    const flood = { rule: "flood", severity: "medium", detail: "", forceAction: "mute" } as const;
    expect(decideAction(0.5, DEFAULT_SETTINGS.thresholds, [flood])).toBe("mute");
    expect(decideAction(0.99, DEFAULT_SETTINGS.thresholds, [flood])).toBe("ban");
  });
});
