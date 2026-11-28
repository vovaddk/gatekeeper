import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { parseCaptchaCallback } from "../../src/domain/captcha.ts";
import { ManualClock } from "../../src/domain/clock.ts";
import { openDatabase } from "../../src/db/database.ts";
import {
  ADMIN,
  CHAT,
  FakeTelegram,
  type Harness,
  NEWBIE,
  OTHER,
  botAdded,
  callback,
  createHarness,
  joined,
  leftChat,
} from "../support/harness.ts";

/** The captcha keyboard of the last captcha message: [{ text, callback_data }]. */
function captchaButtons(h: Harness): { text: string; callback_data: string }[] {
  const sent = h.tg.of("sendMessage").at(-1);
  const markup = sent?.reply_markup as {
    inline_keyboard: { text: string; callback_data: string }[][];
  };
  return markup.inline_keyboard.flat();
}

function rightAndWrong(h: Harness) {
  const buttons = captchaButtons(h);
  const v = h.app.deps.repos.verifications.pendingFor(CHAT.id, NEWBIE.id);
  if (!v) throw new Error("no pending verification");
  const right = buttons[v.answerIndex]!.callback_data;
  const wrong = buttons.find((_, i) => i !== v.answerIndex)!.callback_data;
  return { v, right, wrong };
}

describe("join verification", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.send(botAdded());
    h.tg.clear();
  });

  it("restricts the newcomer, sends a captcha and schedules the timeout", async () => {
    await h.send(joined(NEWBIE));

    const restrict = h.tg.of("restrictChatMember");
    expect(restrict).toHaveLength(1);
    expect(restrict[0]).toMatchObject({ chat_id: CHAT.id, user_id: NEWBIE.id });
    const permissions = restrict[0]!.permissions as Record<string, boolean>;
    expect(Object.values(permissions).every((v) => v === false)).toBe(true);

    const prompt = h.tg.of("sendMessage")[0]!;
    expect(prompt.text).toContain("Max Spamov");
    expect(prompt.text).toContain("120 s");
    expect(captchaButtons(h)).toHaveLength(6); // default mode: pick the emoji

    const jobs = h.app.deps.repos.jobs.pending().filter((j) => j.type === "captcha.timeout");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.runAt).toBe(h.clock.now() + 120_000);
    expect(h.app.deps.repos.audit.recent(CHAT.id, 5).map((e) => e.action)).toContain(
      "captcha_started",
    );
  });

  it("lets the member in on the right answer", async () => {
    await h.send(joined(NEWBIE));
    const { right } = rightAndWrong(h);
    h.tg.clear();

    await h.send(callback(NEWBIE, right));

    const lift = h.tg.of("restrictChatMember");
    expect(lift).toHaveLength(1);
    expect(Object.values(lift[0]!.permissions as Record<string, boolean>).every(Boolean)).toBe(
      true,
    );
    expect(h.tg.of("deleteMessage")).toHaveLength(1); // the captcha message
    expect(h.tg.of("answerCallbackQuery")[0]!.text).toContain("you're in");
    expect(h.app.deps.repos.members.get(CHAT.id, NEWBIE.id)?.verifiedAt).toBe(h.clock.now());
    expect(
      h.app.deps.repos.jobs.pending().filter((j) => j.type === "captcha.timeout"),
    ).toHaveLength(0);
    expect(h.tg.of("banChatMember")).toHaveLength(0);
  });

  it("ignores presses by other members", async () => {
    await h.send(joined(NEWBIE));
    const { right } = rightAndWrong(h);
    h.tg.clear();

    await h.send(callback(OTHER, right));

    expect(h.tg.methods()).toEqual(["answerCallbackQuery"]);
    expect(h.tg.of("answerCallbackQuery")[0]).toMatchObject({ show_alert: true });
    expect(h.app.deps.repos.verifications.pendingFor(CHAT.id, NEWBIE.id)).not.toBeNull();
  });

  it("removes the member (ban + unban) after too many wrong answers", async () => {
    await h.send(joined(NEWBIE));
    const { wrong } = rightAndWrong(h);
    h.tg.clear();

    await h.send(callback(NEWBIE, wrong));
    expect(h.tg.of("answerCallbackQuery")[0]!.text).toContain("Attempts left: 1");
    expect(h.tg.of("banChatMember")).toHaveLength(0);

    await h.send(callback(NEWBIE, wrong));
    expect(h.tg.of("banChatMember")).toHaveLength(1);
    expect(h.tg.of("unbanChatMember")[0]).toMatchObject({
      user_id: NEWBIE.id,
      only_if_banned: true,
    });
    expect(
      h.app.deps.repos.jobs.pending().filter((j) => j.type === "captcha.timeout"),
    ).toHaveLength(0);
    const actions = h.app.deps.repos.audit.recent(CHAT.id, 10).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["captcha_failed", "user_kicked"]));
  });

  it("removes the member when the timeout job fires", async () => {
    await h.send(joined(NEWBIE));
    h.tg.clear();

    h.clock.advance(119_000);
    expect(await h.tick()).toBe(0);
    h.clock.advance(1_000);
    expect(await h.tick()).toBe(1);

    expect(h.tg.methods()).toEqual(["deleteMessage", "banChatMember", "unbanChatMember"]);
    expect(h.app.deps.repos.verifications.latestId(CHAT.id, NEWBIE.id)).not.toBeNull();
    const v = h.app.deps.repos.verifications.get(
      h.app.deps.repos.verifications.latestId(CHAT.id, NEWBIE.id)!,
    );
    expect(v?.status).toBe("expired");
  });

  it("treats a late button press as expired, and the timeout still kicks", async () => {
    await h.send(joined(NEWBIE));
    const { right } = rightAndWrong(h);
    h.clock.advance(121_000);
    h.tg.clear();

    await h.send(callback(NEWBIE, right));
    expect(h.tg.of("restrictChatMember")).toHaveLength(0);
    await h.tick();
    expect(h.tg.of("banChatMember")).toHaveLength(1);
  });

  it("retries the kick when Telegram fails, without kicking twice", async () => {
    await h.send(joined(NEWBIE));
    h.tg.failNext("banChatMember", {
      error_code: 400,
      description: "Bad Request: CHAT_ADMIN_REQUIRED",
    });
    h.clock.advance(120_000);
    await h.tick();
    const job = h.app.deps.repos.jobs.pending().find((j) => j.type === "captcha.timeout");
    expect(job?.attempts).toBe(1); // failed once, rescheduled with backoff

    h.tg.clear();
    h.clock.advance(5_000);
    await h.tick();
    expect(h.tg.of("banChatMember")).toHaveLength(1);
    expect(h.tg.of("unbanChatMember")).toHaveLength(1);
    expect(h.tg.of("deleteMessage")).toHaveLength(0); // the captcha message was deleted on the first run
    expect(h.app.deps.repos.jobs.pending()).toHaveLength(1); // only the weekly stats job is left
  });

  it("never kicks a member who rejoined and passed a newer captcha", async () => {
    await h.send(joined(NEWBIE));
    h.tg.failNext("banChatMember", {
      error_code: 400,
      description: "Bad Request: CHAT_ADMIN_REQUIRED",
    });
    h.clock.advance(120_000);
    await h.tick(); // expired, kick failed → job retries later

    await h.send(joined(NEWBIE)); // they come back
    const { right } = rightAndWrong(h);
    await h.send(callback(NEWBIE, right));
    h.tg.clear();

    h.clock.advance(60_000);
    await h.tick(); // the old job runs again
    expect(h.tg.of("banChatMember")).toHaveLength(0);
  });

  it("survives a restart: the timeout fires from a new process on the same database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gatekeeper-"));
    try {
      const path = join(dir, "test.db");
      const clock = new ManualClock();
      const first = createHarness({ db: openDatabase(path), clock });
      await first.send(botAdded());
      await first.send(joined(NEWBIE));
      first.db.close(); // "crash"

      const tg = new FakeTelegram();
      const second = createHarness({ db: openDatabase(path), clock, tg });
      clock.advance(120_000);
      await second.tick();
      expect(tg.of("banChatMember")).toEqual([expect.objectContaining({ user_id: NEWBIE.id })]);
      expect(tg.of("unbanChatMember")).toHaveLength(1);
      second.db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("cancels the captcha when the newcomer leaves", async () => {
    await h.send(joined(NEWBIE));
    h.tg.clear();
    await h.send(leftChat(NEWBIE));
    expect(h.tg.of("deleteMessage")).toHaveLength(1);
    h.clock.advance(200_000);
    await h.tick();
    expect(h.tg.of("banChatMember")).toHaveLength(0);
  });

  it("does not start a second captcha for a duplicate join update", async () => {
    await h.send(joined(NEWBIE));
    await h.send(joined(NEWBIE));
    expect(h.tg.of("restrictChatMember")).toHaveLength(1);
    expect(h.tg.of("sendMessage")).toHaveLength(1);
  });

  it("skips the captcha for members added by an admin, and for bots", async () => {
    await h.send(joined(NEWBIE, CHAT, ADMIN));
    await h.send(joined({ id: 9999, is_bot: true, first_name: "OtherBot" }));
    expect(h.tg.of("restrictChatMember")).toHaveLength(0);
    expect(h.app.deps.repos.members.get(CHAT.id, NEWBIE.id)?.verifiedAt).not.toBeNull();
  });

  it("supports the math and single-button modes", async () => {
    const chat = h.app.deps.repos.chats.get(CHAT.id)!;
    h.app.deps.repos.chats.saveSettings(
      CHAT.id,
      { ...chat.settings, captcha: { ...chat.settings.captcha, mode: "math" } },
      0,
    );
    await h.send(joined(NEWBIE));
    expect(h.tg.of("sendMessage")[0]!.text).toMatch(/What is <b>\d [+−] \d<\/b>\?/);
    expect(captchaButtons(h)).toHaveLength(4);

    h.app.deps.repos.chats.saveSettings(
      CHAT.id,
      { ...chat.settings, captcha: { ...chat.settings.captcha, mode: "button" } },
      0,
    );
    await h.send(joined(OTHER));
    const buttons = captchaButtons(h);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.text).toBe("✅ I'm human");
    expect(buttons[0]!.callback_data).toMatch(/^cap:\d+:0$/);
    await h.send(callback(OTHER, buttons[0]!.callback_data));
    expect(h.app.deps.repos.members.get(CHAT.id, OTHER.id)?.verifiedAt).not.toBeNull();
  });

  it("does not leave an unenforceable captcha when the bot cannot restrict", async () => {
    h.tg.failNext("restrictChatMember", {
      error_code: 400,
      description: "Bad Request: not enough rights to restrict/unrestrict chat member",
    });
    await h.send(joined(NEWBIE));
    expect(h.tg.of("sendMessage")).toHaveLength(0);
    expect(
      h.app.deps.repos.jobs.pending().filter((j) => j.type === "captcha.timeout"),
    ).toHaveLength(0);
    expect(h.app.deps.repos.audit.recent(CHAT.id, 1)[0]?.action).toBe("action_failed");
  });

  it("speaks the chat's language", async () => {
    const chat = h.app.deps.repos.chats.get(CHAT.id)!;
    h.app.deps.repos.chats.saveSettings(CHAT.id, { ...chat.settings, language: "uk" }, 0);
    await h.send(joined(NEWBIE));
    expect(h.tg.of("sendMessage")[0]!.text).toContain("вітаємо");
  });

  it("parses only well-formed captcha callback data", () => {
    expect(parseCaptchaCallback("cap:12:3")).toEqual({ id: 12, index: 3 });
    expect(parseCaptchaCallback("cap:12:x")).toBeNull();
    expect(parseCaptchaCallback("cap:-1:0")).toBeNull();
  });
});
