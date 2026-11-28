import { sequentialize } from "@grammyjs/runner";
import type { Bot, Context } from "grammy";
import type { ChatMember, InlineKeyboardMarkup, Message } from "grammy/types";
import { parseCaptchaCallback } from "../domain/captcha.ts";
import type { MediaKind } from "../domain/features.ts";
import { tenureOf } from "../db/members.ts";
import { displayName, escapeHtml, mentionHtml, t } from "../i18n.ts";
import {
  type CoreDeps,
  GROUP_ANONYMOUS_BOT_ID,
  describeError,
  isForbiddenError,
} from "../services/deps.ts";
import type { Services } from "../services/index.ts";
import type { IncomingMessage } from "../services/moderation.ts";

/** Bot notices in groups (command replies) disappear after this long. */
const NOTICE_TTL_MS = 30_000;

function isIn(member: ChatMember): boolean {
  return (
    member.status === "member" ||
    member.status === "administrator" ||
    member.status === "creator" ||
    (member.status === "restricted" && member.is_member)
  );
}

function isAdminStatus(member: ChatMember): boolean {
  return member.status === "administrator" || member.status === "creator";
}

function mediaKind(msg: Message): MediaKind {
  if (msg.photo) return "photo";
  if (msg.video || msg.animation || msg.video_note) return "video";
  if (msg.document) return "document";
  if (msg.sticker) return "sticker";
  if (msg.voice || msg.audio) return "voice";
  if (msg.poll || msg.contact || msg.location || msg.venue || msg.dice || msg.story) return "other";
  return "none";
}

/** Strips a grammY message down to what moderation needs; null for service messages etc. */
export function toIncoming(msg: Message, isEdit: boolean): IncomingMessage | null {
  const from = msg.from;
  if (!from) return null;
  // Anonymous admins, the linked channel's auto-forwards, users posting as a channel.
  if (msg.sender_chat || msg.is_automatic_forward) return null;
  const text = msg.text ?? msg.caption ?? "";
  const media = mediaKind(msg);
  if (!text && media === "none") return null;
  return {
    chatId: msg.chat.id,
    chatTitle: "title" in msg.chat ? (msg.chat.title ?? "") : "",
    messageId: msg.message_id,
    user: { id: from.id, name: displayName(from), isBot: from.is_bot },
    text,
    entities: msg.entities ?? msg.caption_entities ?? [],
    isChannelForward: msg.forward_origin?.type === "channel",
    isForward: Boolean(msg.forward_origin),
    hasInlineKeyboard: Boolean(msg.reply_markup?.inline_keyboard.length),
    media,
    isEdit,
  };
}

export function registerHandlers(bot: Bot, deps: CoreDeps, services: Services): void {
  const { repos, clock, api, logger, config, me } = deps;

  // Updates of one chat run in order; different chats run in parallel (with @grammyjs/runner).
  bot.use(sequentialize((ctx: Context) => ctx.chat?.id.toString()));

  const notice = async (
    ctx: Context,
    html: string,
    extra: { reply_markup?: InlineKeyboardMarkup } = {},
  ) => {
    if (!ctx.chat) return;
    try {
      const sent = await ctx.reply(html, {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...(ctx.msg
          ? {
              reply_parameters: {
                message_id: ctx.msg.message_id,
                allow_sending_without_reply: true,
              },
            }
          : {}),
        ...extra,
      });
      if (ctx.chat.type !== "private") {
        repos.jobs.enqueue(
          {
            type: "message.delete",
            chatId: ctx.chat.id,
            payload: { messageId: sent.message_id },
            runAt: clock.now() + NOTICE_TTL_MS,
          },
          clock.now(),
        );
      }
    } catch (error) {
      logger.warn({ err: describeError(error) }, "could not send notice");
    }
  };

  const langOf = (chatId: number) => repos.chats.settings(chatId).language;

  /** Moderator, or an anonymous admin posting as the group itself. */
  const isModeratorCtx = async (ctx: Context): Promise<boolean> => {
    if (!ctx.chat || !ctx.from) return false;
    if (ctx.from.id === GROUP_ANONYMOUS_BOT_ID && ctx.msg?.sender_chat?.id === ctx.chat.id)
      return true;
    return services.admins.isModerator(ctx.chat.id, ctx.from.id);
  };

  // ── The bot itself added / promoted / removed ─────────────────────────────
  bot.on("my_chat_member", async (ctx) => {
    const { chat, old_chat_member, new_chat_member, from } = ctx.myChatMember;
    if (chat.type !== "group" && chat.type !== "supergroup") return;
    await services.lifecycle.onBotStatus(
      { id: chat.id, title: chat.title },
      old_chat_member,
      new_chat_member,
      from.id,
    );
  });

  const groups = bot.chatType(["group", "supergroup"]);

  // Groups the operator did not allow (ALLOWED_CHAT_IDS) get nothing but a goodbye.
  groups.use(async (ctx, next) => {
    if (services.lifecycle.isAllowed(ctx.chat.id)) return next();
    await api.leaveChat(ctx.chat.id).catch(() => undefined);
  });

  // ── Every group message is moderated first, commands included ─────────────
  // (otherwise "/help <spam>" from a non-admin would skip the filters). Moderators and trusted
  // members are skipped inside the pipeline.
  groups.on(["message", "edited_message"], async (ctx, next) => {
    const incoming = toIncoming(ctx.msg, ctx.editedMessage !== undefined);
    if (incoming) {
      repos.chats.ensure(ctx.chat.id, ctx.chat.title ?? "", clock.now());
      const outcome = await services.moderation.handle(incoming);
      if (outcome.kind === "flagged") return;
    }
    await next();
  });

  // ── Joins and leaves (chat_member needs the bot to be an admin) ──────────
  groups.on("chat_member", async (ctx) => {
    const { chat, old_chat_member: before, new_chat_member: after, from } = ctx.chatMember;
    if (isAdminStatus(before) || isAdminStatus(after)) services.admins.invalidate(chat.id);
    const user = after.user;
    if (!isIn(before) && isIn(after)) {
      await services.verification.onJoin(
        chat.id,
        chat.title ?? "",
        { id: user.id, name: displayName(user), isBot: user.is_bot },
        from.id,
      );
    } else if (isIn(before) && !isIn(after)) {
      await services.verification.onLeave(chat.id, user.id);
    }
  });

  // Service messages: joins are handled from chat_member above (one source of truth, so a join
  // can't trigger two captchas); here the "X joined" / "X left" messages are only tidied away.
  groups.on(["message:new_chat_members", "message:left_chat_member"], async (ctx) => {
    if (!repos.chats.settings(ctx.chat.id).deleteServiceMessages) return;
    await ctx.deleteMessage().catch(() => undefined);
  });

  groups.on("message:new_chat_title", (ctx) => {
    repos.chats.upsert(ctx.chat.id, ctx.msg.new_chat_title, clock.now());
  });

  // ── Captcha buttons ───────────────────────────────────────────────────────
  groups.callbackQuery(/^cap:/, async (ctx) => {
    const parsed = parseCaptchaCallback(ctx.callbackQuery.data);
    const text = t(langOf(ctx.chat.id));
    if (!parsed) return ctx.answerCallbackQuery({ text: text.captchaInactive });
    const outcome = await services.verification.onAnswer(parsed.id, ctx.from.id, parsed.index);
    switch (outcome.kind) {
      case "passed":
        return ctx.answerCallbackQuery({ text: text.captchaPassed });
      case "wrong":
        return ctx.answerCallbackQuery({
          text: text.captchaWrong(outcome.attemptsLeft),
          show_alert: true,
        });
      case "not_yours":
        return ctx.answerCallbackQuery({ text: text.captchaNotForYou, show_alert: true });
      case "failed":
      case "inactive":
        return ctx.answerCallbackQuery({ text: text.captchaInactive });
    }
  });

  // ── Report buttons (in the group or in the log chat) ─────────────────────
  bot.callbackQuery(/^rv:([sh]):(\d+)$/, async (ctx) => {
    const [, kind, id] = ctx.match;
    const sample = repos.samples.get(Number(id));
    const text = t(sample ? langOf(sample.chatId) : "en");
    const result = await services.review.verdict(
      Number(id),
      { id: ctx.from.id, name: displayName(ctx.from) },
      kind === "s" ? "spam" : "ham",
    );
    switch (result) {
      case "applied":
        return ctx.answerCallbackQuery({ text: "✓" });
      case "already":
        return ctx.answerCallbackQuery({ text: text.verdictAlready });
      case "forbidden":
        return ctx.answerCallbackQuery({ text: text.verdictForbidden, show_alert: true });
      case "not_found":
        return ctx.answerCallbackQuery({ text: text.captchaInactive });
    }
  });

  // ── Admin commands ────────────────────────────────────────────────────────
  const adminOnly = groups.command([
    "settings",
    "stats",
    "spam",
    "ham",
    "check",
    "trust",
    "untrust",
    "audit",
  ]);
  adminOnly.use(async (ctx, next) => {
    if (await isModeratorCtx(ctx)) return next();
    await notice(ctx, t(langOf(ctx.chat.id)).notModerator);
  });

  adminOnly.command("settings", async (ctx) => {
    const text = t(langOf(ctx.chat.id));
    if (!config.publicUrl) return notice(ctx, text.settingsNoMiniApp);
    const startLink = {
      inline_keyboard: [
        [
          {
            text: text.settingsDmButton,
            url: `https://t.me/${me.username}?start=settings_${ctx.chat.id}`,
          },
        ],
      ],
    };
    if (!ctx.from || ctx.from.id === GROUP_ANONYMOUS_BOT_ID) {
      return notice(ctx, text.settingsNeedStart(me.username), { reply_markup: startLink });
    }
    try {
      await api.sendMessage(ctx.from.id, text.settingsDm(escapeHtml(ctx.chat.title)), {
        parse_mode: "HTML",
        reply_markup: settingsButton(config.publicUrl, ctx.chat.id, text.settingsDmButton),
      });
      await notice(ctx, text.settingsSentToDm);
    } catch (error) {
      if (!isForbiddenError(error)) throw error;
      await notice(ctx, text.settingsNeedStart(me.username), { reply_markup: startLink });
    }
  });

  adminOnly.command("stats", async (ctx) => {
    const days = Math.min(90, Math.max(1, Number.parseInt(ctx.match, 10) || 7));
    await ctx.reply(services.stats.render(ctx.chat.id, days), { parse_mode: "HTML" });
  });

  const replied = (ctx: Context): IncomingMessage | null => {
    const target = ctx.msg?.reply_to_message;
    return target ? toIncoming(target, false) : null;
  };

  for (const label of ["spam", "ham"] as const) {
    adminOnly.command(label, async (ctx) => {
      const text = t(langOf(ctx.chat.id));
      const message = replied(ctx);
      if (!message) return notice(ctx, text.replyRequired);
      const reviewer = { id: ctx.from?.id ?? 0, name: ctx.from ? displayName(ctx.from) : "admin" };
      await services.review.verdictForMessage(message, reviewer, label);
      await ctx.deleteMessage().catch(() => undefined);
      await notice(ctx, label === "spam" ? text.trainedSpam : text.trainedHam);
    });
  }

  adminOnly.command("check", async (ctx) => {
    const text = t(langOf(ctx.chat.id));
    const message = replied(ctx);
    if (!message) return notice(ctx, text.replyRequired);
    const settings = repos.chats.settings(ctx.chat.id);
    const tenure = tenureOf(repos.members.get(ctx.chat.id, message.user.id), clock.now());
    const a = services.moderation.assess(message, tenure, settings, {
      recentMessages: 1,
      duplicateChats: 1,
    });
    const features = (a.classification?.contributions ?? [])
      .slice(0, 6)
      .map(
        (c) =>
          `<code>${escapeHtml(c.token)}</code> ${c.weight > 0 ? "+" : ""}${c.weight.toFixed(2)}`,
      );
    await ctx.reply(
      [
        text.checkTitle(Math.round(a.confidence * 100)),
        a.classification
          ? text.reportClassifier(Math.round(a.classification.pSpam * 100))
          : text.reportClassifierNotReady,
        `${text.checkRules}: ${a.hits.map((h) => escapeHtml(h.detail)).join(" · ") || text.checkNone}`,
        `${text.checkTopFeatures}: ${features.join(", ") || text.checkNone}`,
        `${text.checkAction}: ${text.actionLabels[a.action]}`,
      ].join("\n"),
      {
        parse_mode: "HTML",
        reply_parameters: { message_id: message.messageId, allow_sending_without_reply: true },
      },
    );
  });

  for (const trusted of [true, false]) {
    adminOnly.command(trusted ? "trust" : "untrust", async (ctx) => {
      const text = t(langOf(ctx.chat.id));
      const message = replied(ctx);
      if (!message) return notice(ctx, text.replyRequired);
      repos.members.setTrusted(ctx.chat.id, message.user.id, trusted, clock.now());
      repos.audit.log({
        chatId: ctx.chat.id,
        at: clock.now(),
        actor: "admin",
        actorId: ctx.from?.id ?? null,
        action: trusted ? "trusted" : "untrusted",
        targetUserId: message.user.id,
      });
      const who = mentionHtml(message.user.id, message.user.name);
      await notice(ctx, trusted ? text.trusted(who) : text.untrusted(who));
    });
  }

  adminOnly.command("audit", async (ctx) => {
    const text = t(langOf(ctx.chat.id));
    const entries = repos.audit.recent(ctx.chat.id, 10);
    const lines = entries.map((e) => {
      const time = new Date(e.at).toISOString().slice(5, 16).replace("T", " ");
      const target = e.targetUserId ? ` → <code>${e.targetUserId}</code>` : "";
      return `<code>${time}</code> ${e.actor}${e.actorId ? `:${e.actorId}` : ""} <b>${e.action}</b>${target}`;
    });
    await ctx.reply([text.auditTitle, ...(lines.length ? lines : [text.auditEmpty])].join("\n"), {
      parse_mode: "HTML",
    });
  });

  groups.command("help", (ctx) => notice(ctx, t(langOf(ctx.chat.id)).help));

  // ── Private chat: entry points to the Mini App ────────────────────────────
  const privates = bot.chatType("private");

  const sendChatPicker = async (ctx: Context, userId: number) => {
    const text = t(ctx.from?.language_code === "uk" ? "uk" : "en");
    const chats = repos.chats.chatsModeratedBy(userId).slice(0, 10);
    if (!config.publicUrl) return ctx.reply(text.settingsNoMiniApp);
    if (chats.length === 0) return ctx.reply(text.settingsNoChats);
    const base = config.publicUrl;
    await ctx.reply(text.settingsPickChat, {
      reply_markup: {
        inline_keyboard: chats.map((chat) => [
          { text: chat.title || String(chat.id), web_app: { url: `${base}/app/?chat=${chat.id}` } },
        ]),
      },
    });
  };

  privates.command("start", async (ctx) => {
    const text = t(ctx.from.language_code === "uk" ? "uk" : "en");
    const match = /^settings_(-?\d+)$/.exec(ctx.match);
    if (match && config.publicUrl) {
      const chatId = Number(match[1]);
      const chat = repos.chats.get(chatId);
      if (chat && (await services.admins.isModerator(chatId, ctx.from.id))) {
        return ctx.reply(text.settingsDm(escapeHtml(chat.title)), {
          parse_mode: "HTML",
          reply_markup: settingsButton(config.publicUrl, chatId, text.settingsDmButton),
        });
      }
    }
    await ctx.reply(text.startPrivate);
  });
  privates.command("settings", (ctx) => sendChatPicker(ctx, ctx.from.id));
  privates.command("help", (ctx) =>
    ctx.reply(t(ctx.from.language_code === "uk" ? "uk" : "en").startPrivate),
  );
}

export function settingsButton(
  publicUrl: string,
  chatId: number,
  label: string,
): InlineKeyboardMarkup {
  return {
    inline_keyboard: [[{ text: label, web_app: { url: `${publicUrl}/app/?chat=${chatId}` } }]],
  };
}
