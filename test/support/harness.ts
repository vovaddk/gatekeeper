import type { Transformer } from "grammy";
import type { BotFullInfo, Chat, ChatMember, MessageEntity, Update, User } from "grammy/types";
import { pino } from "pino";
import { type App, createApp } from "../../src/app.ts";
import { type Config, loadConfig } from "../../src/config.ts";
import { ManualClock } from "../../src/domain/clock.ts";
import { seededRng } from "../../src/domain/random.ts";
import { type Db, migrate, openDatabase } from "../../src/db/database.ts";

export const TOKEN = "123456789:AAEhBP0av28T0kSqxZMS-yjcNMWJ5U1sdM0";

export const BOT_INFO: BotFullInfo = {
  id: 123456789,
  is_bot: true,
  first_name: "Gatekeeper",
  username: "gatekeeper_test_bot",
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_guest_queries: false,
  supports_inline_queries: false,
  needs_inline_query_location: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  has_topic_sidebar: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};

export const CHAT = { id: -1001000000001, type: "supergroup", title: "Kyiv Devs" } as const;
export const OTHER_CHAT = { id: -1001000000002, type: "supergroup", title: "Lviv Devs" } as const;
export const OWNER: User = {
  id: 1001,
  is_bot: false,
  first_name: "Olena",
  username: "olena_admin",
};
export const ADMIN: User = { id: 1002, is_bot: false, first_name: "Taras" };
export const MEMBER: User = { id: 2001, is_bot: false, first_name: "Iryna" };
export const NEWBIE: User = { id: 3001, is_bot: false, first_name: "Max", last_name: "Spamov" };
export const OTHER: User = { id: 3002, is_bot: false, first_name: "Anna" };

export interface ApiCall {
  readonly method: string;
  readonly payload: Record<string, unknown>;
}

interface FailureSpec {
  readonly error_code: number;
  readonly description: string;
  readonly parameters?: { retry_after?: number };
}

const ADMIN_RIGHTS = {
  can_be_edited: false,
  is_anonymous: false,
  can_manage_chat: true,
  can_delete_messages: true,
  can_manage_video_chats: true,
  can_restrict_members: true,
  can_promote_members: false,
  can_change_info: true,
  can_invite_users: true,
  can_post_stories: false,
  can_edit_stories: false,
  can_delete_stories: false,
  can_pin_messages: true,
  can_manage_topics: false,
};

export function creator(user: User): ChatMember {
  return { status: "creator", user, is_anonymous: false };
}

export function administrator(user: User, rights: Partial<typeof ADMIN_RIGHTS> = {}): ChatMember {
  return { status: "administrator", user, ...ADMIN_RIGHTS, ...rights } as unknown as ChatMember;
}

export function member(user: User): ChatMember {
  return { status: "member", user };
}

export function left(user: User): ChatMember {
  return { status: "left", user };
}

/**
 * A fake Bot API. It is installed as the innermost transformer, so grammY, auto-retry and the
 * throttler all run for real; only the HTTP call to Telegram is replaced.
 */
export class FakeTelegram {
  readonly calls: ApiCall[] = [];
  readonly admins = new Map<number, ChatMember[]>();
  readonly #failures = new Map<string, FailureSpec[]>();
  #nextMessageId = 5000;

  constructor() {
    const bot = { ...BOT_INFO } as unknown as User;
    for (const chat of [CHAT, OTHER_CHAT]) {
      this.admins.set(chat.id, [creator(OWNER), administrator(ADMIN), administrator(bot)]);
    }
  }

  /** The next `times` calls of `method` fail with this Bot API error. */
  failNext(method: string, failure: FailureSpec, times = 1): void {
    const queue = this.#failures.get(method) ?? [];
    for (let i = 0; i < times; i++) queue.push(failure);
    this.#failures.set(method, queue);
  }

  readonly transformer: Transformer = (_prev, method, payload) => {
    const body = { ...(payload as Record<string, unknown>) };
    this.calls.push({ method, payload: body });
    const failure = this.#failures.get(method)?.shift();
    if (failure) {
      return Promise.resolve({ ok: false, ...failure } as never);
    }
    return Promise.resolve({ ok: true, result: this.#result(method, body) } as never);
  };

  #result(method: string, payload: Record<string, unknown>): unknown {
    switch (method) {
      case "sendMessage":
      case "editMessageText": {
        const chatId = Number(payload.chat_id);
        return {
          message_id: method === "sendMessage" ? this.#nextMessageId++ : Number(payload.message_id),
          date: Math.floor(Date.now() / 1000),
          chat: { id: chatId, type: chatId > 0 ? "private" : "supergroup", title: "chat" },
          text: payload.text,
        };
      }
      case "getChatAdministrators":
        return this.admins.get(Number(payload.chat_id)) ?? [];
      case "getMe":
        return BOT_INFO;
      default:
        return true;
    }
  }

  of(method: string): Record<string, unknown>[] {
    return this.calls.filter((c) => c.method === method).map((c) => c.payload);
  }

  methods(): string[] {
    return this.calls.map((c) => c.method).filter((m) => m !== "getChatAdministrators");
  }

  clear(): void {
    this.calls.length = 0;
  }
}

export interface Harness {
  readonly app: App;
  readonly db: Db;
  readonly clock: ManualClock;
  readonly tg: FakeTelegram;
  readonly config: Config;
  send(update: Omit<Update, "update_id">): Promise<void>;
  tick(): Promise<number>;
}

let updateId = 1;

export function createHarness(
  options: { env?: Record<string, string>; db?: Db; clock?: ManualClock; tg?: FakeTelegram } = {},
): Harness {
  const db = options.db ?? openDatabase(":memory:");
  migrate(db);
  const clock = options.clock ?? new ManualClock();
  const tg = options.tg ?? new FakeTelegram();
  const config = loadConfig({
    BOT_TOKEN: TOKEN,
    THROTTLE: "false",
    PUBLIC_URL: "https://gatekeeper.example.test",
    LOG_LEVEL: "silent",
    ...options.env,
  });
  const app = createApp({
    config,
    db,
    botInfo: BOT_INFO,
    clock,
    rng: seededRng(7),
    logger: pino({ level: "silent" }),
    transformers: [tg.transformer],
  });
  return {
    app,
    db,
    clock,
    tg,
    config,
    send: (update) => app.bot.handleUpdate({ update_id: updateId++, ...update }),
    tick: () => app.services.scheduler.tick(),
  };
}

// ── Update builders ──────────────────────────────────────────────────────────

type GroupChat = { id: number; type: "supergroup"; title: string };

export function botAdded(chat: GroupChat = CHAT, by: User = OWNER): Omit<Update, "update_id"> {
  const bot = { ...BOT_INFO } as unknown as User;
  return {
    my_chat_member: {
      chat: chat as Chat.SupergroupChat,
      from: by,
      date: 1,
      old_chat_member: left(bot) as never,
      new_chat_member: administrator(bot) as never,
    },
  };
}

export function joined(
  user: User,
  chat: GroupChat = CHAT,
  by: User = user,
): Omit<Update, "update_id"> {
  return {
    chat_member: {
      chat: chat as Chat.SupergroupChat,
      from: by,
      date: 1,
      old_chat_member: left(user),
      new_chat_member: member(user),
    },
  };
}

export function leftChat(user: User, chat: GroupChat = CHAT): Omit<Update, "update_id"> {
  return {
    chat_member: {
      chat: chat as Chat.SupergroupChat,
      from: user,
      date: 1,
      old_chat_member: { status: "restricted", user, is_member: true } as ChatMember,
      new_chat_member: left(user),
    },
  };
}

let messageId = 100;

export interface MessageExtras {
  readonly entities?: MessageEntity[];
  readonly reply_to_message?: Record<string, unknown>;
  readonly forward_origin?: Record<string, unknown>;
  readonly message_id?: number;
  readonly edit?: boolean;
}

export function message(
  user: User,
  text: string,
  extras: MessageExtras = {},
  chat: GroupChat = CHAT,
): Omit<Update, "update_id"> {
  const msg = {
    message_id: extras.message_id ?? messageId++,
    date: 1,
    chat,
    from: user,
    text,
    ...(extras.entities ? { entities: extras.entities } : {}),
    ...(extras.reply_to_message ? { reply_to_message: extras.reply_to_message } : {}),
    ...(extras.forward_origin ? { forward_origin: extras.forward_origin } : {}),
  };
  return (extras.edit ? { edited_message: { ...msg, edit_date: 2 } } : { message: msg }) as Omit<
    Update,
    "update_id"
  >;
}

/** A command; `text` is e.g. "/spam". Telegram marks the command with a bot_command entity. */
export function command(
  user: User,
  text: string,
  extras: MessageExtras = {},
  chat: GroupChat = CHAT,
): Omit<Update, "update_id"> {
  const length = text.split(" ")[0]?.length ?? text.length;
  return message(
    user,
    text,
    { ...extras, entities: [{ type: "bot_command", offset: 0, length }] },
    chat,
  );
}

export function callback(
  user: User,
  data: string,
  chat: GroupChat = CHAT,
  messageIdOfButton = 999,
): Omit<Update, "update_id"> {
  return {
    callback_query: {
      id: String(updateId * 7),
      from: user,
      chat_instance: "ci",
      data,
      message: {
        message_id: messageIdOfButton,
        date: 1,
        chat: chat as Chat.SupergroupChat,
        text: "x",
      } as never,
    },
  };
}
