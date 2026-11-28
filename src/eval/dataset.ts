/**
 * A synthetic, labelled dataset of group-chat messages in Ukrainian, Russian and English.
 *
 * Real spam corpora for Telegram groups are not public, so evaluation runs on generated data. It
 * is deliberately not trivially separable:
 *  - ham contains hard negatives: job posts with salaries and links, people selling things,
 *    newcomers introducing themselves, forwards from news channels, shortened map links, CAPS;
 *  - spam contains link-less "write + in DM" bait, aged sleeper accounts and obfuscated text;
 *  - a second chat ("crypto") is a traders' community whose normal talk shares vocabulary with
 *    crypto spam, to measure what per-chat models buy over the global one.
 * Everything is seeded, so the numbers in the README are reproducible with `npm run eval`.
 */
import type { Label } from "../domain/bayes.ts";
import type { EntityLike, MediaKind, MessageInput, Tenure } from "../domain/features.ts";
import { type Rng, pick, randomInt, seededRng } from "../domain/random.ts";

export type Lang = "en" | "uk" | "ru";
export type ChatKind = "general" | "crypto";

export interface LabelledMessage {
  readonly id: number;
  readonly label: Label;
  readonly chat: ChatKind;
  readonly lang: Lang;
  /** Campaign = template index, shared by its translations. Used for held-out evaluation. */
  readonly campaign: string;
  readonly input: MessageInput;
}

const SPAM: Record<Lang, readonly string[]> = {
  en: [
    "Need {n} people for remote work, income from {income} per day, {hours} hours a day. Write me in DM {emoji}",
    "Looking for partners! Earn {income} a week from your phone, no experience needed. Details: {link}",
    "I turned $100 into {income} in 3 days with {platform} signals. Join while it's free {link}",
    "🎁 FREE {coin} AIRDROP! First 500 wallets get {income}. Claim now: {link}",
    "Best casino bonus {pct}% on your first deposit + 200 free spins {emoji} {link}",
    "Hi, I'm {name}, 23, bored tonight... my photos are here {link} {emoji}",
    "Selling aged Telegram and Instagram accounts, verified, cheap. Write {mention}",
    "Who wants to earn extra money? Simple tasks, payouts every day. Write + in DM",
    "Passive income {pct}% per month, guaranteed, licensed fund. Manager: {mention}",
    "ATTENTION! Your account will be blocked, confirm your data here {link}",
    "Investing in {coin} with x{pct} returns, message {mention} for the private group",
    "Urgent! Couriers needed, {income} per day, paid daily, write {mention}",
    "Get state financial aid of {income}, fill in the form {link}",
    "Hey, sorry for writing here, I have a job offer for you, check private messages {emoji}",
  ],
  uk: [
    "Потрібні {n} людей на віддалену роботу, дохід від {income} в день, {hours} години на день. Пишіть в особисті {emoji}",
    "Шукаю партнерів! Заробіток {income} на тиждень з телефону, досвід не потрібен. Деталі: {link}",
    "Я перетворив 100$ на {income} за 3 дні з сигналами {platform}. Заходь поки безкоштовно {link}",
    "🎁 БЕЗКОШТОВНИЙ ЕЙРДРОП {coin}! Перші 500 гаманців отримують {income}. Забирай: {link}",
    "Найкращий бонус казино {pct}% на перший депозит + 200 фріспінів {emoji} {link}",
    "Привіт, я {name}, мені 23, сумно сьогодні ввечері... мої фото тут {link} {emoji}",
    "Продам акаунти Telegram та Instagram, з історією, недорого. Пишіть {mention}",
    "Кому цікавий заробіток? Прості завдання, виплати щодня. Пишіть + в лс",
    "Пасивний дохід {pct}% на місяць, гарантовано, ліцензований фонд. Менеджер: {mention}",
    "УВАГА! Ваш акаунт буде заблоковано, підтвердіть дані тут {link}",
    "Інвестиції в {coin} з прибутком x{pct}, пишіть {mention} для доступу в закриту групу",
    "Терміново потрібні кур'єри, {income} в день, оплата щодня, пишіть {mention}",
    "Отримайте грошову допомогу від держави {income}, заповніть анкету {link}",
    "Вибачте що пишу тут, маю для вас пропозицію роботи, перевірте особисті {emoji}",
  ],
  ru: [
    "Нужны {n} человек на удаленную работу, доход от {income} в день, {hours} часа в день. Пишите в личку {emoji}",
    "Ищу партнеров! Заработок {income} в неделю с телефона, опыт не нужен. Подробности: {link}",
    "Я превратил 100$ в {income} за 3 дня с сигналами {platform}. Заходи пока бесплатно {link}",
    "🎁 БЕСПЛАТНЫЙ ЭЙРДРОП {coin}! Первые 500 кошельков получают {income}. Забирай: {link}",
    "Лучший бонус казино {pct}% на первый депозит + 200 фриспинов {emoji} {link}",
    "Привет, я {name}, мне 23, скучно сегодня вечером... мои фото тут {link} {emoji}",
    "Продам аккаунты Telegram и Instagram, с историей, недорого. Пишите {mention}",
    "Кому интересен заработок? Простые задания, выплаты каждый день. Пишите + в лс",
    "Пассивный доход {pct}% в месяц, гарантированно, лицензированный фонд. Менеджер: {mention}",
    "ВНИМАНИЕ! Ваш аккаунт будет заблокирован, подтвердите данные тут {link}",
    "Инвестиции в {coin} с доходом x{pct}, пишите {mention} для доступа в закрытую группу",
    "Срочно нужны курьеры, {income} в день, оплата ежедневно, пишите {mention}",
    "Получите денежную помощь от государства {income}, заполните анкету {link}",
    "Извините что пишу тут, есть для вас предложение работы, проверьте личные сообщения {emoji}",
  ],
};

const HAM_GENERAL: Record<Lang, readonly string[]> = {
  en: [
    "Does anyone know how to run {tech} behind nginx? I keep getting a 502",
    "Thanks, that fixed it!",
    "Here is the doc I mentioned: {link}",
    "{mention} can you look at the PR when you have a minute?",
    "Meetup on Thursday at 19:00 in {city}, who's coming?",
    "We're hiring a {tech} developer, remote, salary {salary} per month. Details: {link}",
    "Selling my old bike, {price}, pickup in {city}. DM me if interested",
    "Hi everyone, I'm new here, {tech} dev from {city} {emoji}",
    "lol 😂😂",
    "Good morning! Any news about the power outages today?",
    "I'd recommend this article: {link}",
    "Is a ticket to the {tech} conference worth {price}?",
    "Can someone explain why my {tech} build takes 10 minutes?",
    "+1, same problem here",
    "Happy birthday {mention}! 🎉🎂",
    "Moved the call to 15:00, see you there",
    "Who has a spare laptop charger? I'll give it back tomorrow",
    "THANK YOU ALL!!! 🙏",
    "Does anyone know a good dentist in {city}?",
    "The building is collecting {price} per flat for the lift repair",
    "Write me in DM, I'll send you the slides from yesterday",
    "Where is the meetup location? {link}",
  ],
  uk: [
    "Хтось знає, як запустити {tech} за nginx? Постійно отримую 502",
    "Дякую, допомогло!",
    "Ось документація, про яку я казав: {link}",
    "{mention} глянь, будь ласка, PR, коли будеш вільний",
    "Мітап у четвер о 19:00 у місті {city}, хто йде?",
    "Шукаємо {tech} розробника, віддалено, зарплата {salary} на місяць. Деталі: {link}",
    "Продаю старий велосипед, {price}, самовивіз {city}. Пишіть в особисті",
    "Всім привіт, я тут новенький, {tech} розробник з міста {city} {emoji}",
    "ахаха 😂😂",
    "Доброго ранку! Є новини щодо відключень світла сьогодні?",
    "Раджу почитати цю статтю: {link}",
    "Чи вартий квиток на конференцію з {tech} {price}?",
    "Хтось може пояснити, чому білд {tech} триває 10 хвилин?",
    "+1, така ж проблема",
    "З днем народження {mention}! 🎉🎂",
    "Перенесли дзвінок на 15:00, до зустрічі",
    "У кого є зайва зарядка для ноутбука? Поверну завтра",
    "ДЯКУЮ ВСІМ!!! 🙏",
    "Хто знає хорошого стоматолога в місті {city}?",
    "ОСББ збирає {price} з квартири на ремонт ліфта",
    "Напиши мені в особисті, скину слайди з учорашньої зустрічі",
    "Де саме буде зустріч? {link}",
  ],
  ru: [
    "Кто-нибудь знает, как запустить {tech} за nginx? Постоянно получаю 502",
    "Спасибо, помогло!",
    "Вот документация, о которой я говорил: {link}",
    "{mention} глянь, пожалуйста, PR, когда будет минутка",
    "Митап в четверг в 19:00 в городе {city}, кто идет?",
    "Ищем {tech} разработчика, удаленно, зарплата {salary} в месяц. Подробности: {link}",
    "Продаю старый велосипед, {price}, самовывоз {city}. Пишите в личку",
    "Всем привет, я тут новенький, {tech} разработчик из города {city} {emoji}",
    "ахаха 😂😂",
    "Доброе утро! Есть новости по отключениям света сегодня?",
    "Советую почитать эту статью: {link}",
    "Стоит ли билет на конференцию по {tech} {price}?",
    "Кто-нибудь может объяснить, почему билд {tech} идет 10 минут?",
    "+1, такая же проблема",
    "С днем рождения {mention}! 🎉🎂",
    "Перенесли созвон на 15:00, до встречи",
    "У кого есть лишняя зарядка для ноутбука? Верну завтра",
    "СПАСИБО ВСЕМ!!! 🙏",
    "Кто знает хорошего стоматолога в городе {city}?",
    "ОСМД собирает {price} с квартиры на ремонт лифта",
    "Напиши мне в личку, скину слайды со вчерашней встречи",
    "Где именно будет встреча? {link}",
  ],
};

const HAM_CRYPTO: Record<Lang, readonly string[]> = {
  en: [
    "{coin} broke the {cprice} resistance, I'm long with a stop at {cprice}",
    "What do you think about staking yields on {platform}? 5% seems low",
    "Sold half of my {coin} today, taking profit",
    "Chart for today: {link}",
    "Anyone using {platform} for futures? The fees look high",
    "Airdrop season is over, nothing worth claiming anymore",
    "Don't fall for 'x10 guaranteed' offers, guys, there's no such thing",
    "{mention} what's your entry for {coin}?",
    "Bitcoin dominance is at 58%, alts will bleed",
    "Market looks bearish this week, I'm in stablecoins",
    "Made {income} on the {coin} pump yesterday, lucky timing",
  ],
  uk: [
    "{coin} пробив опір {cprice}, я в лонгу зі стопом на {cprice}",
    "Що думаєте про дохідність стейкінгу на {platform}? 5% якось мало",
    "Продав половину {coin} сьогодні, фіксую прибуток",
    "Графік на сьогодні: {link}",
    "Хтось торгує ф'ючерсами на {platform}? Комісії здаються високими",
    "Сезон ейрдропів закінчився, нічого вартого вже не роздають",
    "Не ведіться на 'x10 гарантовано', хлопці, такого не буває",
    "{mention} яка в тебе точка входу по {coin}?",
    "Домінація біткоїна 58%, альти будуть падати",
    "Ринок цього тижня ведмежий, я в стейблах",
    "Заробив {income} на пампі {coin} учора, пощастило з таймінгом",
  ],
  ru: [
    "{coin} пробил сопротивление {cprice}, я в лонге со стопом на {cprice}",
    "Что думаете про доходность стейкинга на {platform}? 5% как-то мало",
    "Продал половину {coin} сегодня, фиксирую прибыль",
    "График на сегодня: {link}",
    "Кто-то торгует фьючерсами на {platform}? Комиссии кажутся высокими",
    "Сезон эйрдропов закончился, ничего стоящего уже не раздают",
    "Не ведитесь на 'x10 гарантированно', ребята, такого не бывает",
    "{mention} какая у тебя точка входа по {coin}?",
    "Доминация биткоина 58%, альты будут падать",
    "Рынок на этой неделе медвежий, я в стейблах",
    "Заработал {income} на пампе {coin} вчера, повезло с таймингом",
  ],
};

const NAMES: Record<Lang, readonly string[]> = {
  en: ["Anna", "Kate", "Olivia", "Mia", "Sophie"],
  uk: ["Оля", "Катя", "Аня", "Марина", "Софія"],
  ru: ["Оля", "Катя", "Аня", "Марина", "Соня"],
};
const CITIES: Record<Lang, readonly string[]> = {
  en: ["Kyiv", "Lviv", "Odesa", "Kharkiv", "Dnipro", "Warsaw"],
  uk: ["Київ", "Львів", "Одеса", "Харків", "Дніпро", "Варшава"],
  ru: ["Киев", "Львов", "Одесса", "Харьков", "Днепр", "Варшава"],
};
const FILLERS: Record<Lang, readonly string[]> = {
  en: ["pls", "thanks", "😊", "guys", "!!", "?", "btw", "asap"],
  uk: ["будь ласка", "дякую", "😊", "хлопці", "!!", "?", "до речі", "терміново"],
  ru: ["пожалуйста", "спасибо", "😊", "ребята", "!!", "?", "кстати", "срочно"],
};
const INCOMES = ["$300", "$500", "$1000", "500$", "1500 грн", "3000 грн", "20000 ₽", "400 USDT"];
const SALARIES = ["$3000", "$4500", "$6000", "120000 грн", "4000 USD"];
const PRICES = ["2000 грн", "$150", "3500 грн", "200 грн", "€80", "1200 ₽"];
const CRYPTO_PRICES = ["$98,000", "3400$", "0.52", "$105k", "2.1"];
const COINS = ["BTC", "ETH", "SOL", "TON", "USDT", "NOT"];
const PLATFORMS = ["Binance", "Bybit", "OKX", "Whitebit"];
const TECH = ["Node.js", ".NET", "React", "Docker", "PostgreSQL", "Kotlin", "Go"];
const EMOJI = ["🔥", "💰", "🚀", "✅", "💸", "😍", "👇", "🤑", "👋", "🙂"];
const SPAM_LINKS = [
  "https://bit.ly/3xYz9Qa",
  "t.me/+AbCdEf123xyz",
  "https://t.me/easy_money_club",
  "crypto-profit.xyz",
  "https://bonus-casino.top/ref=77",
  "https://airdrop-claim.site/claim",
  "binance-gift.click",
  "https://t.me/joinchat/XyZ0987",
  "cutt.ly/earnfast",
  "https://lonely-hearts.online/id=5",
  "https://forms-gov-help.online/anketa",
];
const HAM_LINKS = [
  "https://github.com/grammyjs/grammY",
  "https://learn.microsoft.com/dotnet/core/",
  "https://www.youtube.com/watch?v=aBcD123",
  "https://uk.wikipedia.org/wiki/Kyiv",
  "https://nodejs.org/en/blog",
  "https://docs.docker.com/compose/",
  "https://www.pravda.com.ua/news/",
  "https://stackoverflow.com/questions/123456",
  "https://maps.app.goo.gl/x7Yt",
  "https://t.me/kyiv_events/123",
  "https://djinni.co/jobs/12345",
];
const CRYPTO_LINKS = [
  "https://www.coingecko.com/en/coins/bitcoin",
  "https://www.tradingview.com/chart/abc",
  "https://etherscan.io/tx/0xabc123",
  "https://t.me/cryptonews_ua/555",
];
const SPAM_MENTIONS = ["@money_manager_77", "@support_bonus", "@anna_invest", "@best_job_hr"];
const HAM_MENTIONS = ["@olena_dev", "@maksym_k", "@ira_pm", "@taras_ops"];

const LATIN_LOOKALIKE: Record<string, string> = {
  а: "a",
  с: "c",
  е: "e",
  і: "i",
  о: "o",
  р: "p",
  х: "x",
  у: "y",
};
const CYRILLIC_LOOKALIKE: Record<string, string> = Object.fromEntries(
  Object.entries(LATIN_LOOKALIKE).map(([c, l]) => [l, c]),
);

/** Swaps a share of letters for look-alikes from the other alphabet, as spammers do. */
function obfuscate(text: string, rng: Rng, rate: number): string {
  let out = "";
  for (const ch of text) {
    const swap = LATIN_LOOKALIKE[ch] ?? CYRILLIC_LOOKALIKE[ch];
    out += swap && rng() < rate ? swap : ch;
  }
  return out;
}

function fill(template: string, rng: Rng, lang: Lang, label: Label, chat: ChatKind): string {
  const links = label === "spam" ? SPAM_LINKS : chat === "crypto" ? CRYPTO_LINKS : HAM_LINKS;
  const mentions = label === "spam" ? SPAM_MENTIONS : HAM_MENTIONS;
  const slots: Record<string, () => string> = {
    n: () => String(randomInt(rng, 2, 10)),
    income: () => pick(rng, INCOMES),
    salary: () => pick(rng, SALARIES),
    price: () => pick(rng, PRICES),
    cprice: () => pick(rng, CRYPTO_PRICES),
    hours: () => String(randomInt(rng, 1, 4)),
    pct: () => String(pick(rng, [10, 30, 50, 100, 150, 200])),
    coin: () => pick(rng, COINS),
    platform: () => pick(rng, PLATFORMS),
    tech: () => pick(rng, TECH),
    city: () => pick(rng, CITIES[lang]),
    name: () => pick(rng, NAMES[lang]),
    emoji: () => pick(rng, EMOJI) + (rng() < 0.4 ? pick(rng, EMOJI) : ""),
    link: () => pick(rng, links),
    mention: () => pick(rng, mentions),
  };
  return template.replace(/\{(\w+)\}/g, (_, slot: string) => slots[slot]?.() ?? "");
}

function spamTenure(rng: Rng): Tenure {
  const r = rng();
  if (r < 0.55) {
    return { hoursInChat: rng() * 0.9, messageCount: 0, verified: rng() < 0.6, trusted: false };
  }
  if (r < 0.8) {
    return {
      hoursInChat: 1 + rng() * 22,
      messageCount: randomInt(rng, 0, 2),
      verified: true,
      trusted: false,
    };
  }
  if (r < 0.9) {
    return {
      hoursInChat: 30 + rng() * 120,
      messageCount: randomInt(rng, 1, 5),
      verified: true,
      trusted: false,
    };
  }
  return { hoursInChat: null, messageCount: randomInt(rng, 0, 30), verified: true, trusted: false };
}

function hamTenure(rng: Rng): Tenure {
  const r = rng();
  if (r < 0.12) {
    return {
      hoursInChat: rng() * 20,
      messageCount: randomInt(rng, 0, 2),
      verified: true,
      trusted: false,
    };
  }
  if (r < 0.3) {
    return {
      hoursInChat: 24 + rng() * 600,
      messageCount: randomInt(rng, 3, 50),
      verified: true,
      trusted: false,
    };
  }
  return {
    hoursInChat: null,
    messageCount: randomInt(rng, 10, 500),
    verified: true,
    trusted: false,
  };
}

/** Typos, dropped and doubled letters: people (and spammers) do not type templates verbatim. */
function addNoise(text: string, rng: Rng): string {
  const words = text.split(" ");
  const out: string[] = [];
  for (const word of words) {
    const protectedWord = /[@/.:]/.test(word) || word.length < 4;
    if (!protectedWord && words.length > 4 && rng() < 0.06) continue;
    if (!protectedWord && rng() < 0.05) {
      const chars = [...word];
      const i = randomInt(rng, 1, chars.length - 2);
      const a = chars[i] as string;
      chars[i] = chars[i + 1] as string;
      chars[i + 1] = a;
      out.push(chars.join(""));
      continue;
    }
    if (!protectedWord && rng() < 0.04) {
      const chars = [...word];
      const i = randomInt(rng, 0, chars.length - 1);
      chars.splice(i, 0, chars[i] as string);
      out.push(chars.join(""));
      continue;
    }
    out.push(word);
  }
  return out.join(" ");
}

function makeMessage(id: number, label: Label, chat: ChatKind, rng: Rng): LabelledMessage {
  const lang = pick(rng, ["en", "uk", "uk", "ru"] as const);
  const family =
    label === "spam" ? "spam" : chat === "crypto" && rng() < 0.75 ? "crypto" : "general";
  const templates =
    family === "spam" ? SPAM[lang] : family === "crypto" ? HAM_CRYPTO[lang] : HAM_GENERAL[lang];
  const templateIndex = randomInt(rng, 0, templates.length - 1);
  let text = addNoise(fill(templates[templateIndex] ?? "", rng, lang, label, chat), rng);
  if (rng() < 0.3) text = `${text} ${pick(rng, FILLERS[lang])}`;
  if (rng() < 0.15) text = text.toLowerCase();
  if (label === "spam") {
    if (rng() < 0.25) text = obfuscate(text, rng, 0.35);
    if (rng() < 0.1) text = text.replace(/ /g, (s) => (rng() < 0.3 ? "​" + s : s));
    if (rng() < 0.1) text = text.replace("t.me/", "t . me/");
    if (rng() < 0.12) text = text.toUpperCase();
  }

  const entities: EntityLike[] = [];
  // Some spam hides the URL behind a word ("here"), like a text_link entity in Telegram.
  if (label === "spam" && rng() < 0.15) {
    const link = SPAM_LINKS.find((l) => text.includes(l));
    if (link) {
      const word = lang === "en" ? "here" : "тут";
      const offset = text.indexOf(link);
      text = text.replace(link, word);
      entities.push({ type: "text_link", offset, length: word.length, url: link });
    }
  }

  const channelForward = rng() < (label === "spam" ? 0.12 : 0.1);
  const media: MediaKind = rng() < (label === "spam" ? 0.2 : 0.15) ? "photo" : "none";
  return {
    id,
    label,
    chat,
    lang,
    campaign: `${family}:${templateIndex}`,
    input: {
      text,
      entities,
      isChannelForward: channelForward,
      isForward: channelForward || rng() < 0.05,
      hasInlineKeyboard: rng() < (label === "spam" ? 0.04 : 0.005),
      media,
      tenure: label === "spam" ? spamTenure(rng) : hamTenure(rng),
    },
  };
}

export interface DatasetOptions {
  readonly seed: number;
  /** Messages in the general chat. */
  readonly general: number;
  readonly generalSpamShare: number;
  /** Messages in the crypto traders' chat. */
  readonly crypto: number;
  readonly cryptoSpamShare: number;
}

export const DEFAULT_DATASET: DatasetOptions = {
  seed: 42,
  general: 2400,
  generalSpamShare: 0.35,
  crypto: 600,
  cryptoSpamShare: 0.3,
};

export function generateDataset(options: DatasetOptions = DEFAULT_DATASET): LabelledMessage[] {
  const rng = seededRng(options.seed);
  const out: LabelledMessage[] = [];
  let id = 1;
  for (let i = 0; i < options.general; i++) {
    out.push(makeMessage(id++, rng() < options.generalSpamShare ? "spam" : "ham", "general", rng));
  }
  for (let i = 0; i < options.crypto; i++) {
    out.push(makeMessage(id++, rng() < options.cryptoSpamShare ? "spam" : "ham", "crypto", rng));
  }
  return out;
}

/**
 * Group split by campaign: a campaign is either entirely in training or entirely in the test set
 * (in all three languages). Fold `k` of `folds` takes campaigns whose index ≡ k (mod folds).
 */
export function campaignSplit<T extends { campaign: string }>(
  items: readonly T[],
  fold: number,
  folds: number,
): { train: T[]; test: T[] } {
  const inTest = (item: T) => Number(item.campaign.split(":")[1]) % folds === fold;
  return { train: items.filter((m) => !inTest(m)), test: items.filter(inTest) };
}

/** Stratified split: the same share of spam and ham goes to the test set. */
export function stratifiedSplit<T extends { label: Label }>(
  items: readonly T[],
  testShare: number,
  rng: Rng,
): { train: T[]; test: T[] } {
  const train: T[] = [];
  const test: T[] = [];
  for (const label of ["spam", "ham"] as const) {
    const group = items.filter((m) => m.label === label);
    const shuffled = group
      .map((item) => ({ item, key: rng() }))
      .sort((a, b) => a.key - b.key)
      .map((x) => x.item);
    const cut = Math.round(shuffled.length * testShare);
    test.push(...shuffled.slice(0, cut));
    train.push(...shuffled.slice(cut));
  }
  return { train, test };
}
