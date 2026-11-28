import { beforeEach, describe, expect, it } from "vitest";
import { extractFeatures } from "../../src/domain/features.ts";
import type { ChatSettings } from "../../src/domain/settings.ts";
import { generateDataset } from "../../src/eval/dataset.ts";
import { GLOBAL_SCOPE } from "../../src/db/model-store.ts";
import {
  ADMIN,
  CHAT,
  type Harness,
  MEMBER,
  NEWBIE,
  OTHER,
  OTHER_CHAT,
  OWNER,
  botAdded,
  callback,
  command,
  createHarness,
  joined,
  message,
} from "../support/harness.ts";

function configure(
  h: Harness,
  patch: (s: ChatSettings) => ChatSettings,
  chatId: number = CHAT.id,
): void {
  const chat = h.app.deps.repos.chats.get(chatId)!;
  h.app.deps.repos.chats.saveSettings(chatId, patch(chat.settings), 0);
}

const noCaptcha = (s: ChatSettings): ChatSettings => ({
  ...s,
  captcha: { ...s.captcha, enabled: false },
});

function reportButtons(h: Harness): string[] {
  const report = h.tg.of("sendMessage").find((m) => String(m.text).includes("Suspected spam"));
  const markup = report?.reply_markup as
    { inline_keyboard: { callback_data: string }[][] } | undefined;
  return markup?.inline_keyboard.flat().map((b) => b.callback_data) ?? [];
}

async function newcomerSpam(
  h: Harness,
  text = "Earn $500 a day from home, details: https://bit.ly/3xYz9Qa",
) {
  await h.send(joined(NEWBIE));
  h.tg.clear();
  await h.send(message(NEWBIE, text, { message_id: 777 }));
}

describe("moderation pipeline", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.send(botAdded());
    configure(h, noCaptcha);
    h.tg.clear();
  });

  it("deletes a shortened link from a newcomer and reports it with verdict buttons", async () => {
    await newcomerSpam(h);

    expect(h.tg.of("deleteMessage")).toEqual([{ chat_id: CHAT.id, message_id: 777 }]);
    const report = h.tg.of("sendMessage").at(-1)!;
    expect(report.chat_id).toBe(CHAT.id);
    expect(report.text).toContain("Suspected spam");
    expect(report.text).toContain("shortened or hidden link from a newcomer (bit.ly)");
    expect(report.text).toContain("classifier still learning");
    expect(report.reply_parameters).toBeUndefined(); // the message is gone, nothing to reply to
    expect(reportButtons(h)).toEqual([
      expect.stringMatching(/^rv:s:\d+$/),
      expect.stringMatching(/^rv:h:\d+$/),
    ]);
    const actions = h.app.deps.repos.audit.recent(CHAT.id, 5).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["message_deleted", "reported"]));
  });

  it("an admin's 'spam' verdict bans, trains both models and closes the report", async () => {
    await newcomerSpam(h);
    const [spamButton] = reportButtons(h);
    h.tg.clear();

    await h.send(callback(ADMIN, spamButton!));

    expect(h.tg.of("banChatMember")[0]).toMatchObject({
      user_id: NEWBIE.id,
      revoke_messages: true,
    });
    expect(String(h.tg.of("editMessageText")[0]!.text)).toContain("Marked as spam by");
    expect(h.app.deps.repos.model.totals(CHAT.id).spamDocs).toBe(1);
    expect(h.app.deps.repos.model.totals(GLOBAL_SCOPE).spamDocs).toBe(1);
    expect(h.tg.of("answerCallbackQuery")[0]!.text).toBe("✓");

    h.tg.clear();
    await h.send(callback(OWNER, spamButton!));
    expect(h.tg.of("answerCallbackQuery")[0]!.text).toBe("Already decided.");
    expect(h.app.deps.repos.model.totals(CHAT.id).spamDocs).toBe(1);
  });

  it("flipping a verdict to 'not spam' unbans and moves the training example", async () => {
    await newcomerSpam(h);
    const [spamButton, hamButton] = reportButtons(h);
    await h.send(callback(ADMIN, spamButton!));
    h.tg.clear();

    await h.send(callback(OWNER, hamButton!));

    expect(h.tg.of("unbanChatMember")[0]).toMatchObject({
      user_id: NEWBIE.id,
      only_if_banned: true,
    });
    expect(h.app.deps.repos.model.totals(CHAT.id)).toMatchObject({ spamDocs: 0, hamDocs: 1 });
  });

  it("ignores verdicts from members who are not moderators", async () => {
    await newcomerSpam(h);
    const [spamButton] = reportButtons(h);
    h.tg.clear();

    await h.send(callback(MEMBER, spamButton!));

    expect(h.tg.of("banChatMember")).toHaveLength(0);
    expect(h.tg.of("answerCallbackQuery")[0]).toMatchObject({ show_alert: true });
    expect(h.app.deps.repos.model.totals(CHAT.id).spamDocs).toBe(0);
  });

  it("lets established members and moderators talk, links included", async () => {
    await h.send(message(MEMBER, "Here is the doc I mentioned: https://docs.docker.com/compose/"));
    await h.send(message(ADMIN, "Earn $500 a day https://bit.ly/abc"));
    expect(h.tg.methods()).toEqual([]);
  });

  it("only reports a plain link from a newcomer (no deletion)", async () => {
    await h.send(joined(NEWBIE));
    h.tg.clear();
    await h.send(message(NEWBIE, "Hi all, my GitHub: https://github.com/max", { message_id: 778 }));
    expect(h.tg.of("deleteMessage")).toHaveLength(0);
    const report = h.tg.of("sendMessage").at(-1)!;
    expect(report.reply_parameters).toMatchObject({ message_id: 778 });
  });

  it("respects allow-listed domains", async () => {
    configure(h, (s) => ({ ...s, rules: { ...s.rules, allowedDomains: ["github.com"] } }));
    await h.send(joined(NEWBIE));
    h.tg.clear();
    await h.send(message(NEWBIE, "Hi all, my GitHub: https://github.com/max"));
    expect(h.tg.methods()).toEqual([]);
  });

  it("mutes a flooding member", async () => {
    for (let i = 0; i < 7; i++) {
      await h.send(message(MEMBER, `message number ${i}`));
      h.clock.advance(500);
    }
    const restrict = h.tg.of("restrictChatMember");
    expect(restrict).toHaveLength(1);
    expect(restrict[0]!.until_date).toBe(Math.floor((h.clock.now() - 500) / 1000) + 3600);
    expect(h.tg.of("deleteMessage")).toHaveLength(1);
  });

  it("/spam as a reply deletes, bans and trains; non-admins are refused", async () => {
    const target = {
      message_id: 900,
      date: 1,
      chat: CHAT,
      from: MEMBER,
      text: "cheap followers, write me",
    };
    await h.send(command(OTHER, "/spam", { reply_to_message: target }));
    expect(h.tg.of("banChatMember")).toHaveLength(0);
    expect(String(h.tg.of("sendMessage")[0]!.text)).toContain("for admins");
    h.tg.clear();

    await h.send(command(ADMIN, "/spam", { reply_to_message: target }));
    expect(h.tg.of("deleteMessage").map((d) => d.message_id)).toContain(900);
    expect(h.tg.of("banChatMember")[0]).toMatchObject({ user_id: MEMBER.id });
    expect(h.app.deps.repos.model.totals(CHAT.id).spamDocs).toBe(1);
    // The notice disappears by itself.
    expect(h.app.deps.repos.jobs.pending().some((j) => j.type === "message.delete")).toBe(true);
  });

  it("moderates commands from non-admins too ('/help <spam>' is not a loophole)", async () => {
    await h.send(joined(NEWBIE));
    h.tg.clear();
    await h.send(command(NEWBIE, "/help earn now https://bit.ly/3xYz9Qa"));
    expect(h.tg.of("deleteMessage")).toHaveLength(1);
    expect(h.tg.of("sendMessage").every((m) => String(m.text).includes("Suspected spam"))).toBe(
      true,
    );
  });

  it("catches an edited message that turned into spam", async () => {
    await h.send(joined(NEWBIE));
    await h.send(message(NEWBIE, "hello everyone", { message_id: 4242 }));
    h.tg.clear();
    await h.send(
      message(NEWBIE, "hello everyone https://t.me/+AbCdEf123", { message_id: 4242, edit: true }),
    );
    expect(h.tg.of("deleteMessage")).toEqual([{ chat_id: CHAT.id, message_id: 4242 }]);
  });

  it("a trained classifier catches link-less spam from an established account", async () => {
    for (const m of generateDataset()) {
      if (m.chat !== "general") continue;
      h.app.deps.repos.model.train([GLOBAL_SCOPE], extractFeatures(m.input).tokens, m.label, 1);
    }
    await h.send(
      message(MEMBER, "Кому цікавий заробіток? Прості завдання, виплати щодня. Пишіть + в лс"),
    );
    const sample = h.app.deps.repos.samples.latestForMessage(
      CHAT.id,
      h.tg.of("deleteMessage")[0]?.message_id as number,
    );
    expect(sample?.pSpam).toBeGreaterThan(0.9);
    expect(h.tg.of("deleteMessage")).toHaveLength(1);

    h.tg.clear();
    await h.send(message(MEMBER, "Хтось знає, як запустити Docker за nginx? Постійно отримую 502"));
    expect(h.tg.methods()).toEqual([]);
  });

  it("sends reports to the log chat when one is configured", async () => {
    await h.send(botAdded(OTHER_CHAT));
    configure(h, (s) => ({ ...s, logChatId: OTHER_CHAT.id }));
    await newcomerSpam(h);
    const report = h.tg.of("sendMessage").at(-1)!;
    expect(report.chat_id).toBe(OTHER_CHAT.id);
    expect(report.text).toContain("Chat: Kyiv Devs");
  });

  it("still reports when the bot lacks the rights to act", async () => {
    await h.send(joined(NEWBIE));
    h.tg.clear();
    h.tg.failNext("deleteMessage", {
      error_code: 400,
      description: "Bad Request: message can't be deleted for everyone",
    });
    h.tg.failNext("deleteMessage", {
      error_code: 400,
      description: "Bad Request: not enough rights",
    });
    await h.send(message(NEWBIE, "Earn https://bit.ly/x"));
    // "can't be deleted" counts as settled; check the second case explicitly:
    h.tg.clear();
    await h.send(message(NEWBIE, "Earn more https://bit.ly/y"));
    expect(String(h.tg.of("sendMessage")[0]!.text)).toContain("reported to admins");
    expect(h.app.deps.repos.audit.recent(CHAT.id, 10).map((e) => e.action)).toContain(
      "action_failed",
    );
  });

  it("waits out a 429 (auto-retry) instead of dropping the action", async () => {
    await h.send(joined(NEWBIE));
    h.tg.clear();
    h.tg.failNext("deleteMessage", {
      error_code: 429,
      description: "Too Many Requests: retry after 0",
      parameters: { retry_after: 0 },
    });
    await h.send(message(NEWBIE, "Earn https://bit.ly/x", { message_id: 31 }));
    expect(h.tg.of("deleteMessage")).toEqual([
      { chat_id: CHAT.id, message_id: 31 },
      { chat_id: CHAT.id, message_id: 31 },
    ]);
    expect(h.app.deps.repos.audit.recent(CHAT.id, 5).map((e) => e.action)).toContain(
      "message_deleted",
    );
  });

  it("handles many groups concurrently through the throttler", async () => {
    const t = createHarness({ env: { THROTTLE: "true" } });
    const chats = [1, 2, 3].map((i) => ({
      id: -1002000000000 - i,
      type: "supergroup" as const,
      title: `Group ${i}`,
    }));
    for (const chat of chats) {
      t.tg.admins.set(chat.id, t.tg.admins.get(CHAT.id)!);
      await t.send(botAdded(chat));
      configure(t, noCaptcha, chat.id);
    }
    t.tg.clear();
    const spammers = [0, 1, 2, 3].map((i) => ({
      id: 7000 + i,
      is_bot: false,
      first_name: `S${i}`,
    }));
    for (const chat of chats) for (const s of spammers) await t.send(joined(s, chat));
    await Promise.all(
      chats.flatMap((chat) =>
        spammers.map((s) => t.send(message(s, "Earn https://bit.ly/x", {}, chat))),
      ),
    );
    expect(t.tg.of("deleteMessage")).toHaveLength(12);
    expect(
      t.tg.of("sendMessage").filter((m) => String(m.text).includes("Suspected spam")),
    ).toHaveLength(12);
  });
});
