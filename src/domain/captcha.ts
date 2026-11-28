import { type Rng, pick, randomInt, shuffle } from "./random.ts";

export type CaptchaMode = "button" | "emoji" | "math";

export interface Challenge {
  readonly mode: CaptchaMode;
  /** What the newcomer is asked: the target emoji, or a sum such as "7 + 5". Empty for "button". */
  readonly prompt: string;
  /** Button labels in display order. For "button" mode a single placeholder, localised on render. */
  readonly options: readonly string[];
  readonly answerIndex: number;
}

/** Emoji that are easy to tell apart on every platform. */
export const CAPTCHA_EMOJI = [
  "🍎",
  "🚗",
  "🐶",
  "⚽",
  "🎸",
  "🌵",
  "🍕",
  "🚀",
  "🐱",
  "🌻",
  "🎈",
  "🔑",
  "🦊",
  "🍌",
  "⏰",
  "📚",
] as const;

export function createChallenge(mode: CaptchaMode, rng: Rng): Challenge {
  switch (mode) {
    case "button":
      return { mode, prompt: "", options: ["human"], answerIndex: 0 };
    case "emoji": {
      const options = shuffle(rng, CAPTCHA_EMOJI).slice(0, 6);
      const answerIndex = randomInt(rng, 0, options.length - 1);
      return { mode, prompt: options[answerIndex] ?? "", options, answerIndex };
    }
    case "math": {
      const plus = rng() < 0.5;
      let a = randomInt(rng, 2, 9);
      let b = randomInt(rng, 2, 9);
      if (!plus && b > a) [a, b] = [b, a];
      const answer = plus ? a + b : a - b;
      const wrong = new Set<number>();
      while (wrong.size < 3) {
        const candidate = answer + pick(rng, [-3, -2, -1, 1, 2, 3, 10]);
        if (candidate >= 0 && candidate !== answer) wrong.add(candidate);
      }
      const options = shuffle(rng, [answer, ...wrong]).map(String);
      return {
        mode,
        prompt: `${a} ${plus ? "+" : "−"} ${b}`,
        options,
        answerIndex: options.indexOf(String(answer)),
      };
    }
  }
}

export function isCorrect(
  challenge: Pick<Challenge, "answerIndex" | "options">,
  index: number,
): boolean {
  return (
    Number.isInteger(index) && index === challenge.answerIndex && index < challenge.options.length
  );
}

/** Callback data for a captcha button: `cap:<verificationId>:<optionIndex>` (≤ 64 bytes). */
export function captchaCallbackData(verificationId: number, index: number): string {
  return `cap:${verificationId}:${index}`;
}

export function parseCaptchaCallback(data: string): { id: number; index: number } | null {
  const match = /^cap:(\d{1,15}):(\d{1,2})$/.exec(data);
  if (!match) return null;
  return { id: Number(match[1]), index: Number(match[2]) };
}
