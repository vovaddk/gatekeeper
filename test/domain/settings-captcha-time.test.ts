import { describe, expect, it } from "vitest";
import { createChallenge, isCorrect } from "../../src/domain/captcha.ts";
import { seededRng } from "../../src/domain/random.ts";
import {
  ChatSettingsSchema,
  DEFAULT_SETTINGS,
  applySettingsPatch,
  diffSettings,
  parseStoredSettings,
} from "../../src/domain/settings.ts";
import { nextWeeklySlot, zonedTimeToUtc } from "../../src/domain/time.ts";

describe("settings", () => {
  it("defaults are valid", () => {
    expect(ChatSettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
  });

  it("applies deep patches and drops unknown keys", () => {
    const result = applySettingsPatch(DEFAULT_SETTINGS, {
      captcha: { mode: "math" },
      rules: { blocklist: ["  CASINO "] },
      hacker: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.settings.captcha).toMatchObject({ mode: "math", enabled: true });
    expect(result.settings.rules.blocklist).toEqual(["casino"]);
    expect("hacker" in result.settings).toBe(false);
  });

  it("rejects thresholds out of order, with the offending path", () => {
    const result = applySettingsPatch(DEFAULT_SETTINGS, { thresholds: { delete: 0.4 } });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toMatchObject({ path: "thresholds.delete" });
  });

  it("allows disabling an action with null, and rejects nonsense", () => {
    expect(applySettingsPatch(DEFAULT_SETTINGS, { thresholds: { ban: null } }).ok).toBe(true);
    expect(applySettingsPatch(DEFAULT_SETTINGS, { captcha: { timeoutSeconds: 5 } }).ok).toBe(false);
    expect(
      applySettingsPatch(DEFAULT_SETTINGS, { rules: { allowedDomains: ["not a domain"] } }).ok,
    ).toBe(false);
    expect(applySettingsPatch(DEFAULT_SETTINGS, [1, 2]).ok).toBe(false);
  });

  it("falls back to defaults for corrupt or outdated stored JSON", () => {
    expect(parseStoredSettings("{oops")).toEqual(DEFAULT_SETTINGS);
    expect(parseStoredSettings('{"captcha":{"mode":"voice"}}')).toEqual(DEFAULT_SETTINGS);
    expect(parseStoredSettings('{"muteMinutes":5}').muteMinutes).toBe(5);
  });

  it("lists changed paths for the audit log", () => {
    const next = {
      ...DEFAULT_SETTINGS,
      captcha: { ...DEFAULT_SETTINGS.captcha, mode: "math" as const },
      muteMinutes: 5,
    };
    expect(diffSettings(DEFAULT_SETTINGS, next)).toEqual(["captcha.mode", "muteMinutes"]);
  });
});

describe("captcha challenges", () => {
  it("always contain exactly one correct answer", () => {
    const rng = seededRng(1);
    for (let i = 0; i < 200; i++) {
      for (const mode of ["button", "emoji", "math"] as const) {
        const c = createChallenge(mode, rng);
        expect(isCorrect(c, c.answerIndex)).toBe(true);
        expect(new Set(c.options).size).toBe(c.options.length);
        if (mode === "math") {
          const [a, op, b] = c.prompt.split(" ");
          const value = op === "+" ? Number(a) + Number(b) : Number(a) - Number(b);
          expect(c.options[c.answerIndex]).toBe(String(value));
          expect(value).toBeGreaterThanOrEqual(0);
        }
        if (mode === "emoji") expect(c.options[c.answerIndex]).toBe(c.prompt);
      }
    }
  });

  it("rejects out-of-range answers", () => {
    const c = createChallenge("emoji", seededRng(2));
    expect(isCorrect(c, -1)).toBe(false);
    expect(isCorrect(c, 99)).toBe(false);
    expect(isCorrect(c, 1.5)).toBe(false);
  });
});

describe("weekly slot", () => {
  it("is the next Monday 09:00 in the chat's time zone, across DST", () => {
    // Friday 2026-03-27 12:00 UTC → Monday 2026-03-30 09:00 Kyiv (UTC+3 after DST on Mar 29).
    const slot = nextWeeklySlot(Date.UTC(2026, 2, 27, 12), "Europe/Kyiv", 1, 9);
    expect(new Date(slot).toISOString()).toBe("2026-03-30T06:00:00.000Z");
    // Winter: UTC+2.
    expect(new Date(nextWeeklySlot(Date.UTC(2026, 0, 7), "Europe/Kyiv", 1, 9)).toISOString()).toBe(
      "2026-01-12T07:00:00.000Z",
    );
  });

  it("skips to next week when today's slot has passed", () => {
    const mondayAfterNine = zonedTimeToUtc(2026, 11, 23, 9, 30, "Europe/Kyiv");
    expect(new Date(nextWeeklySlot(mondayAfterNine, "Europe/Kyiv", 1, 9)).toISOString()).toBe(
      "2026-11-30T07:00:00.000Z",
    );
  });
});
