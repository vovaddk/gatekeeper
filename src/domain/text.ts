/**
 * Text normalisation for Ukrainian, Russian and English chat messages.
 *
 * Spammers dodge keyword filters with invisible characters, look-alike letters from another
 * alphabet ("сrурtо" written with Latin c/p/o inside Cyrillic, or the other way round), stretched
 * letters ("FREEEEE") and odd Unicode forms. Everything here undoes those tricks so that the
 * classifier sees one canonical token per word, and reports how much obfuscation it found,
 * because the obfuscation itself is a strong spam signal.
 */

/** Zero-width, bidi-control and filler characters used to split words invisibly. */
const INVISIBLE: ReadonlySet<number> = new Set([
  0x00ad,
  0x034f,
  0x061c,
  0x115f,
  0x1160,
  0x17b4,
  0x17b5,
  0x180e,
  0x3164,
  0xfeff,
  0xffa0,
  ...range(0x200b, 0x200f),
  ...range(0x202a, 0x202e),
  ...range(0x2060, 0x2064),
  ...range(0x2066, 0x206f),
]);

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/** Lowercase Latin letters that render (almost) identically to a Cyrillic letter. */
const LATIN_TO_CYRILLIC: Readonly<Record<string, string>> = {
  a: "а",
  c: "с",
  e: "е",
  i: "і",
  j: "ј",
  k: "к",
  o: "о",
  p: "р",
  x: "х",
  y: "у",
};
const CYRILLIC_TO_LATIN: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(LATIN_TO_CYRILLIC).map(([latin, cyr]) => [cyr, latin]),
);

const LATIN = /\p{Script=Latin}/u;
const CYRILLIC = /\p{Script=Cyrillic}/u;
const LATIN_G = /\p{Script=Latin}/gu;
const CYRILLIC_G = /\p{Script=Cyrillic}/gu;
const PICTOGRAPHIC = /\p{Extended_Pictographic}/gu;

/** Removes zero-width and other invisible characters, applies NFKC (folds 𝐟𝐫𝐞𝐞, ｆｒｅｅ, …). */
export function cleanText(text: string): string {
  let out = "";
  for (const ch of text.normalize("NFKC")) {
    if (!INVISIBLE.has(ch.codePointAt(0) ?? 0)) out += ch;
  }
  return out;
}

/** True when a single word mixes Latin and Cyrillic letters — almost never legitimate. */
export function isMixedScript(word: string): boolean {
  return LATIN.test(word) && CYRILLIC.test(word);
}

/**
 * Maps look-alike letters into the word's dominant alphabet: "сrурtо" → "сryptо"-style
 * Frankenwords become all-Latin or all-Cyrillic. Digits used as letters ("0" for "o") inside
 * mixed words are folded too. Expects a lowercase word.
 */
export function foldHomoglyphs(word: string): string {
  const latin = word.match(LATIN_G)?.length ?? 0;
  const cyrillic = word.match(CYRILLIC_G)?.length ?? 0;
  if (latin === 0 && cyrillic === 0) return word;
  // Letters that have no twin in the other alphabet decide the script best.
  let distinctLatin = 0;
  let distinctCyrillic = 0;
  for (const ch of word) {
    if (LATIN.test(ch) && !(ch in LATIN_TO_CYRILLIC)) distinctLatin++;
    else if (CYRILLIC.test(ch) && !(ch in CYRILLIC_TO_LATIN)) distinctCyrillic++;
  }
  const toCyrillic =
    distinctCyrillic !== distinctLatin ? distinctCyrillic > distinctLatin : cyrillic >= latin;
  const map = toCyrillic ? LATIN_TO_CYRILLIC : CYRILLIC_TO_LATIN;
  const chars = [...word];
  return chars
    .map((ch, i) => {
      // "0" between two letters is a letter "o" in disguise ("fr0m", "з0лото").
      if (ch === "0" && /\p{L}/u.test(chars[i - 1] ?? "") && /\p{L}/u.test(chars[i + 1] ?? "")) {
        return toCyrillic ? "о" : "o";
      }
      return map[ch] ?? ch;
    })
    .join("");
}

/** "FREEEEE" → "free", "сууупер" → "супер": runs of 3+ identical letters collapse to one. */
export function squeezeRepeats(word: string): string {
  return word.replace(/(\p{L})\1{2,}/gu, "$1");
}

const STOP_WORDS = new Set(
  [
    // English
    "the a an and or but if of to in on at for by with from as is are was were be been it its this that these those i you he she we they me my your our their his her them us do does did not no so than then there here what which who how all any can will just about into out up",
    // Ukrainian
    "і й та а але або що це як в у на з із до від за по про для не ні так же же ж чи то ще вже бо коли де хто його її їх ми ви він вона вони я ти мене тебе нас вас є був була було були буде цей ця ці той та те там тут теж також лише тільки",
    // Russian
    "и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между",
  ]
    .join(" ")
    .split(/\s+/),
);

const CYRILLIC_SUFFIXES = [
  "ування",
  "ювання",
  "ішого",
  "ейший",
  "ання",
  "яння",
  "ення",
  "ість",
  "ості",
  "ться",
  "тися",
  "ами",
  "ями",
  "ові",
  "еві",
  "ого",
  "ому",
  "ими",
  "ыми",
  "ій",
  "ий",
  "ый",
  "ой",
  "ої",
  "ою",
  "ею",
  "ая",
  "яя",
  "ое",
  "ее",
  "ие",
  "ые",
  "ых",
  "их",
  "ым",
  "им",
  "ом",
  "ем",
  "ам",
  "ям",
  "ах",
  "ях",
  "ів",
  "ов",
  "ев",
  "ть",
  "ти",
  "ся",
  "сь",
  "а",
  "я",
  "о",
  "е",
  "и",
  "і",
  "у",
  "ю",
  "ь",
  "й",
  "ы",
].sort((a, b) => b.length - a.length);

const ENGLISH_SUFFIXES: readonly [string, string][] = [
  ["ingly", ""],
  ["edly", ""],
  ["ing", ""],
  ["ies", "y"],
  ["ied", "y"],
  ["ed", ""],
  ["ly", ""],
  ["es", ""],
  ["s", ""],
];

/**
 * Light stemming. Cyrillic words (Ukrainian and Russian share most endings) lose one inflectional
 * suffix and are truncated to 6 letters, so "заробіток", "заробітку", "заробітки" meet in one
 * token. English words lose common inflections ("earning" → "earn").
 */
export function stem(word: string): string {
  if (CYRILLIC.test(word)) {
    let base = word;
    for (const suffix of CYRILLIC_SUFFIXES) {
      if (base.endsWith(suffix) && base.length - suffix.length >= 3) {
        base = base.slice(0, -suffix.length);
        break;
      }
    }
    return base.slice(0, 6);
  }
  if (/^[a-z]+$/.test(word)) {
    for (const [suffix, replacement] of ENGLISH_SUFFIXES) {
      if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
        return word.slice(0, -suffix.length) + replacement;
      }
    }
  }
  return word;
}

export interface TokenizeResult {
  /** Canonical word tokens (folded, squeezed, stemmed, stop words removed). */
  readonly words: string[];
  /** Words that mixed Latin and Cyrillic letters before folding. */
  readonly mixedScriptWords: number;
}

/** Tokenises already-cleaned text that has URLs and @mentions removed. */
export function tokenize(text: string): TokenizeResult {
  const words: string[] = [];
  let mixedScriptWords = 0;
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!raw) continue;
    if (/^\p{N}+$/u.test(raw)) {
      if (raw.length >= 3) words.push("<num>");
      continue;
    }
    let word = raw;
    if (isMixedScript(word) || /\p{L}0\p{L}/u.test(word)) {
      if (isMixedScript(word)) mixedScriptWords++;
      word = foldHomoglyphs(word);
    }
    word = squeezeRepeats(word);
    if (word.length < 2 || STOP_WORDS.has(word)) continue;
    words.push(stem(word));
  }
  return { words, mixedScriptWords };
}

/** Share of emoji among letters and emoji (0..1). */
export function emojiRatio(text: string): number {
  const emoji = text.match(PICTOGRAPHIC)?.length ?? 0;
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  return emoji + letters === 0 ? 0 : emoji / (emoji + letters);
}

export interface CapsStats {
  readonly letters: number;
  readonly ratio: number;
}

/** Share of uppercase letters among cased letters. */
export function capsStats(text: string): CapsStats {
  let letters = 0;
  let upper = 0;
  for (const ch of text) {
    const lower = ch.toLowerCase();
    const up = ch.toUpperCase();
    if (lower === up) continue; // not a cased letter
    letters++;
    if (ch === up) upper++;
  }
  return { letters, ratio: letters === 0 ? 0 : upper / letters };
}

/** Stable short hash of the canonical text, for cross-chat duplicate detection. */
export function textFingerprint(words: readonly string[]): string {
  // FNV-1a over the sorted unique words: robust to reordering and small edits in punctuation.
  const canonical = [...new Set(words)].sort().join(" ");
  let hash = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
