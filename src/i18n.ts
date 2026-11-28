/**
 * Group-facing texts in English and Ukrainian. `uk` is typed as `Dict`, so a missing or
 * misspelled translation is a compile error. All dynamic values are HTML-escaped by callers.
 */

export type Lang = "en" | "uk";

export interface WeeklyStatsView {
  readonly title: string;
  readonly messages: number;
  readonly joins: number;
  readonly passed: number;
  readonly failed: number;
  readonly deleted: number;
  readonly muted: number;
  readonly banned: number;
  readonly reported: number;
  readonly verdictSpam: number;
  readonly verdictHam: number;
  readonly topRules: readonly { rule: string; n: number }[];
  readonly modelDocs: { readonly spam: number; readonly ham: number };
  readonly days: number;
}

const en = {
  captchaButton: (name: string, seconds: number) =>
    `👋 ${name}, welcome! Press the button below within ${seconds} s to show you're human.`,
  captchaEmoji: (name: string, emoji: string, seconds: number) =>
    `👋 ${name}, welcome! Press ${emoji} within ${seconds} s to show you're human.`,
  captchaMath: (name: string, expression: string, seconds: number) =>
    `👋 ${name}, welcome! What is <b>${expression}</b>? Answer within ${seconds} s to show you're human.`,
  captchaHumanButton: "✅ I'm human",
  captchaNotForYou: "This check is for another member.",
  captchaWrong: (left: number) => `Wrong answer. Attempts left: ${left}.`,
  captchaPassed: "Thanks, you're in! 🎉",
  captchaInactive: "This check is no longer active.",
  reportTitle: (percent: number) => `🚨 <b>Suspected spam</b> · ${percent}%`,
  reportFrom: "From",
  reportChat: "Chat",
  reportAction: "Action",
  reportSignals: "Signals",
  reportClassifier: (percent: number) => `classifier ${percent}%`,
  reportClassifierNotReady: "classifier still learning",
  reportText: "Text",
  actionLabels: {
    none: "none",
    report: "reported to admins",
    delete: "🗑 deleted",
    mute: "🗑 deleted · 🔇 muted",
    ban: "🗑 deleted · ⛔ banned",
  },
  buttonSpam: "✅ Spam · ban",
  buttonHam: "↩️ Not spam",
  verdictSpam: (admin: string) => `✅ Marked as spam by ${admin}: user banned, model trained.`,
  verdictHam: (admin: string) =>
    `↩️ Marked as not spam by ${admin}: restrictions lifted, model trained.`,
  verdictAlready: "Already decided.",
  verdictForbidden: "Only admins who can restrict members can decide.",
  notModerator: "This command is for admins who can restrict members.",
  replyRequired: "Reply to a message with this command.",
  trainedSpam: "Marked as spam: message deleted, sender banned, model trained.",
  trainedHam: "Marked as not spam, model trained.",
  trusted: (name: string) => `${name} is now trusted: their messages skip the filters.`,
  untrusted: (name: string) => `${name} is no longer trusted.`,
  settingsSentToDm: "I've sent you the settings in a private message.",
  settingsNeedStart: (botUsername: string) =>
    `Open @${botUsername} in a private chat and press Start, then run /settings here again.`,
  settingsNoMiniApp:
    "The settings Mini App needs PUBLIC_URL (an HTTPS address) in the bot's configuration.",
  settingsDm: (title: string) => `⚙️ Settings for <b>${title}</b>:`,
  settingsDmButton: "Open settings",
  settingsPickChat: "Pick a group to configure:",
  settingsNoChats:
    "I don't know any groups you moderate yet. Add me to a group as an admin and run /settings there.",
  startPrivate:
    "Hi! I'm Gatekeeper: I check newcomers with a captcha and keep spam out of groups. Add me to a group as an admin (delete messages + ban users), then run /settings there.",
  botAdded:
    "👋 Hi! I'm Gatekeeper. Make me an admin with <b>Delete messages</b> and <b>Ban users</b> rights, and I'll check newcomers and filter spam. Admins: /settings, /help.",
  botMissingRights:
    "⚠️ I need the <b>Delete messages</b> and <b>Ban users</b> admin rights to protect this group.",
  help: [
    "<b>Gatekeeper</b>: captcha for newcomers, spam filter, audit log.",
    "",
    "Admin commands:",
    "/settings: open the settings Mini App",
    "/stats: activity of the last 7 days (/stats 30)",
    "/spam (reply): delete, ban and train the filter",
    "/ham (reply): mark as not spam and train the filter",
    "/check (reply): why the filter scores a message the way it does",
    "/trust, /untrust (reply): exempt a member from the filters",
    "/audit: the last actions",
  ].join("\n"),
  checkTitle: (percent: number) => `🔎 <b>Spam confidence ${percent}%</b>`,
  checkAction: "Would do",
  checkTopFeatures: "Strongest features",
  checkRules: "Rules",
  checkNone: "none",
  auditTitle: "🧾 <b>Last actions</b>",
  auditEmpty: "Nothing yet.",
  weeklyStats: (s: WeeklyStatsView) =>
    [
      `📊 <b>${s.title}</b>: last ${s.days} days`,
      "",
      `💬 Messages checked: ${s.messages}`,
      `🚪 Joins: ${s.joins} · passed captcha: ${s.passed} · removed: ${s.failed}`,
      `🗑 Deleted: ${s.deleted} · 🔇 muted: ${s.muted} · ⛔ banned: ${s.banned} · 🚨 reported: ${s.reported}`,
      `🧑‍⚖️ Admin verdicts: ${s.verdictSpam} spam, ${s.verdictHam} not spam` +
        (s.verdictSpam + s.verdictHam > 0
          ? ` (${Math.round((100 * s.verdictSpam) / (s.verdictSpam + s.verdictHam))}% of reviewed flags were right)`
          : ""),
      s.topRules.length > 0
        ? `📏 Top rules: ${s.topRules.map((r) => `${r.rule} (${r.n})`).join(", ")}`
        : "📏 No rules fired.",
      `🧠 Model trained on ${s.modelDocs.spam} spam and ${s.modelDocs.ham} legitimate messages for this chat.`,
    ].join("\n"),
};

export type Dict = typeof en;

const uk: Dict = {
  captchaButton: (name, seconds) =>
    `👋 ${name}, вітаємо! Натисніть кнопку нижче протягом ${seconds} с, щоб підтвердити, що ви людина.`,
  captchaEmoji: (name, emoji, seconds) =>
    `👋 ${name}, вітаємо! Натисніть ${emoji} протягом ${seconds} с, щоб підтвердити, що ви людина.`,
  captchaMath: (name, expression, seconds) =>
    `👋 ${name}, вітаємо! Скільки буде <b>${expression}</b>? Дайте відповідь протягом ${seconds} с, щоб підтвердити, що ви людина.`,
  captchaHumanButton: "✅ Я людина",
  captchaNotForYou: "Ця перевірка для іншого учасника.",
  captchaWrong: (left) => `Неправильна відповідь. Залишилось спроб: ${left}.`,
  captchaPassed: "Дякуємо, ласкаво просимо! 🎉",
  captchaInactive: "Ця перевірка вже неактивна.",
  reportTitle: (percent) => `🚨 <b>Схоже на спам</b> · ${percent}%`,
  reportFrom: "Від",
  reportChat: "Чат",
  reportAction: "Дія",
  reportSignals: "Сигнали",
  reportClassifier: (percent) => `класифікатор ${percent}%`,
  reportClassifierNotReady: "класифікатор ще навчається",
  reportText: "Текст",
  actionLabels: {
    none: "немає",
    report: "передано адмінам",
    delete: "🗑 видалено",
    mute: "🗑 видалено · 🔇 обмежено",
    ban: "🗑 видалено · ⛔ заблоковано",
  },
  buttonSpam: "✅ Спам · бан",
  buttonHam: "↩️ Не спам",
  verdictSpam: (admin) =>
    `✅ ${admin} позначив(-ла) як спам: користувача заблоковано, модель навчено.`,
  verdictHam: (admin) => `↩️ ${admin} позначив(-ла) як не спам: обмеження знято, модель навчено.`,
  verdictAlready: "Рішення вже ухвалено.",
  verdictForbidden: "Вирішувати можуть лише адміни з правом обмежувати учасників.",
  notModerator: "Ця команда для адмінів із правом обмежувати учасників.",
  replyRequired: "Надішліть цю команду у відповідь на повідомлення.",
  trainedSpam: "Позначено як спам: повідомлення видалено, автора заблоковано, модель навчено.",
  trainedHam: "Позначено як не спам, модель навчено.",
  trusted: (name) => `${name} тепер у довірених: фільтри не перевіряють їхні повідомлення.`,
  untrusted: (name) => `${name} більше не в довірених.`,
  settingsSentToDm: "Надіслав налаштування в особисті повідомлення.",
  settingsNeedStart: (botUsername) =>
    `Відкрийте @${botUsername} в особистих повідомленнях, натисніть Start і знову виконайте /settings тут.`,
  settingsNoMiniApp:
    "Для Mini App з налаштуваннями потрібен PUBLIC_URL (HTTPS-адреса) у конфігурації бота.",
  settingsDm: (title) => `⚙️ Налаштування для <b>${title}</b>:`,
  settingsDmButton: "Відкрити налаштування",
  settingsPickChat: "Оберіть групу для налаштування:",
  settingsNoChats:
    "Я ще не знаю груп, які ви модеруєте. Додайте мене в групу як адміна й виконайте там /settings.",
  startPrivate:
    "Привіт! Я Gatekeeper: перевіряю новачків капчею й не пускаю спам у групи. Додайте мене в групу як адміна (видалення повідомлень + блокування), а потім виконайте там /settings.",
  botAdded:
    "👋 Привіт! Я Gatekeeper. Зробіть мене адміном із правами <b>Видаляти повідомлення</b> та <b>Блокувати користувачів</b>, і я перевірятиму новачків та фільтруватиму спам. Адмінам: /settings, /help.",
  botMissingRights:
    "⚠️ Щоб захищати групу, мені потрібні права адміна <b>Видаляти повідомлення</b> та <b>Блокувати користувачів</b>.",
  help: [
    "<b>Gatekeeper</b>: капча для новачків, спам-фільтр, журнал дій.",
    "",
    "Команди для адмінів:",
    "/settings: відкрити Mini App з налаштуваннями",
    "/stats: активність за 7 днів (/stats 30)",
    "/spam (у відповідь): видалити, заблокувати й навчити фільтр",
    "/ham (у відповідь): позначити як не спам і навчити фільтр",
    "/check (у відповідь): чому фільтр так оцінює повідомлення",
    "/trust, /untrust (у відповідь): звільнити учасника від фільтрів",
    "/audit: останні дії",
  ].join("\n"),
  checkTitle: (percent) => `🔎 <b>Ймовірність спаму ${percent}%</b>`,
  checkAction: "Дія",
  checkTopFeatures: "Найсильніші ознаки",
  checkRules: "Правила",
  checkNone: "немає",
  auditTitle: "🧾 <b>Останні дії</b>",
  auditEmpty: "Поки нічого.",
  weeklyStats: (s) =>
    [
      `📊 <b>${s.title}</b>: останні ${s.days} днів`,
      "",
      `💬 Перевірено повідомлень: ${s.messages}`,
      `🚪 Вступили: ${s.joins} · пройшли капчу: ${s.passed} · видалено: ${s.failed}`,
      `🗑 Видалено: ${s.deleted} · 🔇 обмежено: ${s.muted} · ⛔ заблоковано: ${s.banned} · 🚨 скарг: ${s.reported}`,
      `🧑‍⚖️ Рішення адмінів: ${s.verdictSpam} спам, ${s.verdictHam} не спам` +
        (s.verdictSpam + s.verdictHam > 0
          ? ` (${Math.round((100 * s.verdictSpam) / (s.verdictSpam + s.verdictHam))}% перевірених спрацювань були слушними)`
          : ""),
      s.topRules.length > 0
        ? `📏 Найчастіші правила: ${s.topRules.map((r) => `${r.rule} (${r.n})`).join(", ")}`
        : "📏 Правила не спрацьовували.",
      `🧠 Модель цього чату навчена на ${s.modelDocs.spam} спам- і ${s.modelDocs.ham} звичайних повідомленнях.`,
    ].join("\n"),
};

const dictionaries: Record<Lang, Dict> = { en, uk };

export function t(lang: Lang): Dict {
  return dictionaries[lang];
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** `<a href="tg://user?id=…">Name</a>`, safe for HTML parse mode. */
export function mentionHtml(userId: number, name: string): string {
  return `<a href="tg://user?id=${userId}">${escapeHtml(name)}</a>`;
}

export function displayName(user: {
  first_name: string;
  last_name?: string;
  username?: string;
}): string {
  const full = [user.first_name, user.last_name].filter(Boolean).join(" ").trim();
  return (full || (user.username ? `@${user.username}` : "user")).slice(0, 64);
}
