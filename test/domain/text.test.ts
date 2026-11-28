import { describe, expect, it } from "vitest";
import {
  capsStats,
  cleanText,
  emojiRatio,
  foldHomoglyphs,
  isMixedScript,
  squeezeRepeats,
  stem,
  textFingerprint,
  tokenize,
} from "../../src/domain/text.ts";

describe("text normalisation", () => {
  it("removes invisible characters and folds Unicode look-alike forms", () => {
    expect(cleanText("fr​ee mo⁠ney")).toBe("free money");
    expect(cleanText("ｆｒｅｅ 𝐦𝐨𝐧𝐞𝐲")).toBe("free money");
    expect(cleanText("пр­ивіт")).toBe("привіт");
  });

  it("detects words that mix Latin and Cyrillic letters", () => {
    expect(isMixedScript("заработок")).toBe(false);
    expect(isMixedScript("зaрaбoтoк")).toBe(true); // Latin a and o inside
    expect(isMixedScript("crypto")).toBe(false);
  });

  it("folds look-alikes into the word's dominant alphabet", () => {
    expect(foldHomoglyphs("зaрaбoтoк")).toBe("заработок");
    expect(foldHomoglyphs("сrурtо")).toBe("crypto");
    expect(foldHomoglyphs("fr0m")).toBe("from"); // a zero between letters is a letter o
    expect(tokenize("free m0ney").words).toEqual(["free", "money"]);
    expect(tokenize("100k usdt").words).toEqual(["100k", "usdt"]);
  });

  it("squeezes stretched letters", () => {
    expect(squeezeRepeats("freeeee")).toBe("fre");
    expect(squeezeRepeats("сууупер")).toBe("супер");
    expect(squeezeRepeats("cool")).toBe("cool");
  });

  it("stems Ukrainian, Russian and English inflections to one token", () => {
    const uk = ["заробіток", "заробітку", "заробітки"].map(stem);
    expect(new Set(uk).size).toBe(1);
    const ru = ["заработок", "заработка", "заработку"].map(stem);
    expect(new Set(ru).size).toBe(1);
    expect(stem("earning")).toBe("earn");
    expect(stem("payouts")).toBe("payout");
    expect(stem("cities")).toBe("city");
  });

  it("drops stop words and short tokens, normalises numbers and counts obfuscation", () => {
    const result = tokenize("Пишіть мені в лс, зaрaбoтoк від 1500 на день!");
    expect(result.words).not.toContain("в");
    expect(result.words).toContain("<num>");
    expect(result.mixedScriptWords).toBe(1);
  });

  it("measures caps and emoji", () => {
    expect(capsStats("HELLO world").ratio).toBeCloseTo(0.5);
    expect(capsStats("123 !!!").letters).toBe(0);
    expect(emojiRatio("🔥🔥 ok")).toBeCloseTo(0.5);
  });

  it("fingerprints text independently of word order and punctuation", () => {
    const a = textFingerprint(tokenize("Earn money fast, join now!").words);
    const b = textFingerprint(tokenize("join now - earn money FAST").words);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}$/);
  });
});
