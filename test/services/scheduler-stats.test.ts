import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../../src/config.ts";
import { DAY } from "../../src/domain/clock.ts";
import { migrate, openDatabase } from "../../src/db/database.ts";
import { JobsRepo } from "../../src/db/jobs.ts";
import { MAX_ATTEMPTS, backoff } from "../../src/services/scheduler.ts";
import {
  CHAT,
  NEWBIE,
  TOKEN,
  botAdded,
  createHarness,
  joined,
  message,
} from "../support/harness.ts";

describe("job queue", () => {
  const fresh = () => {
    const db = openDatabase(":memory:");
    migrate(db);
    return new JobsRepo(db);
  };

  it("deduplicates by key and leases each job to one poller", () => {
    const jobs = fresh();
    expect(jobs.enqueue({ type: "maintenance.daily", runAt: 100, dedupeKey: "m" }, 0)).toBe(true);
    expect(jobs.enqueue({ type: "maintenance.daily", runAt: 100, dedupeKey: "m" }, 0)).toBe(false);
    expect(jobs.lease(50, 10, 1000)).toHaveLength(0); // not due
    expect(jobs.lease(100, 10, 1000)).toHaveLength(1);
    expect(jobs.lease(100, 10, 1000)).toHaveLength(0); // leased
    expect(jobs.lease(1100, 10, 1000)).toHaveLength(1); // lease expired: a crashed worker's job runs again
  });

  it("backs off exponentially and parks dead jobs", () => {
    expect([1, 2, 3].map(backoff)).toEqual([5000, 10000, 20000]);
    expect(backoff(20)).toBe(600_000);
    const jobs = fresh();
    jobs.enqueue({ type: "message.delete", runAt: 0 }, 0);
    const [job] = jobs.lease(0, 1, 1000);
    jobs.fail(job!.id, "boom", null);
    expect(jobs.pending()).toHaveLength(0);
    expect(jobs.dead()[0]).toMatchObject({ type: "message.delete" });
  });

  it("the scheduler marks a job dead after MAX_ATTEMPTS failures", async () => {
    const h = createHarness();
    h.app.deps.repos.jobs.enqueue(
      { type: "message.delete", chatId: CHAT.id, payload: { messageId: 1 }, runAt: h.clock.now() },
      h.clock.now(),
    );
    h.tg.failNext(
      "deleteMessage",
      { error_code: 400, description: "Bad Request: CHAT_ADMIN_REQUIRED" },
      MAX_ATTEMPTS,
    );
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await h.tick();
      h.clock.advance(15 * 60_000);
    }
    expect(h.app.deps.repos.jobs.dead()).toHaveLength(1);
    expect(h.tg.of("deleteMessage")).toHaveLength(MAX_ATTEMPTS);
  });
});

describe("stats", () => {
  it("collects a week of activity and sends it on schedule, then reschedules", async () => {
    const h = createHarness();
    await h.send(botAdded());
    await h.send(joined(NEWBIE));
    await h.send(message(NEWBIE, "Earn https://bit.ly/x"));
    const view = h.app.services.stats.collect(CHAT.id, 7);
    expect(view).toMatchObject({ joins: 1, messages: 1, deleted: 1, reported: 1 });
    expect(view.topRules[0]?.rule).toBe("newcomer_link");

    const weekly = h.app.deps.repos.jobs.pending().find((j) => j.type === "stats.weekly")!;
    h.tg.clear();
    h.clock.set(weekly.runAt);
    await h.tick();
    expect(String(h.tg.of("sendMessage")[0]!.text)).toContain("Kyiv Devs</b>: last 7 days");
    const next = h.app.deps.repos.jobs.pending().find((j) => j.type === "stats.weekly")!;
    expect(next.runAt).toBe(weekly.runAt + 7 * DAY);
  });

  it("forgets message texts after the retention period", async () => {
    const h = createHarness({ env: { RETENTION_DAYS: "1" } });
    await h.send(botAdded());
    await h.send(joined(NEWBIE));
    await h.send(message(NEWBIE, "Earn https://bit.ly/x", { message_id: 55 }));
    h.clock.advance(2 * DAY);
    h.app.services.stats.maintenance();
    expect(h.app.deps.repos.samples.latestForMessage(CHAT.id, 55)?.text).toBeNull();
    expect(h.app.deps.repos.samples.latestForMessage(CHAT.id, 55)?.tokens.length).toBeGreaterThan(
      0,
    );
  });

  it("the bot being removed cancels the chat's jobs", async () => {
    const h = createHarness();
    await h.send(botAdded());
    await h.send(joined(NEWBIE));
    expect(h.app.deps.repos.jobs.pending().length).toBeGreaterThan(0);
    const bot = { id: 123456789, is_bot: true, first_name: "Gatekeeper" };
    await h.send({
      my_chat_member: {
        chat: CHAT,
        from: { id: 1001, is_bot: false, first_name: "Olena" },
        date: 1,
        old_chat_member: { status: "administrator", user: bot } as never,
        new_chat_member: { status: "left", user: bot } as never,
      },
    });
    expect(h.app.deps.repos.jobs.pending()).toHaveLength(0);
    expect(h.app.deps.repos.chats.get(CHAT.id)?.active).toBe(false);
  });
});

describe("configuration", () => {
  it("requires a token and explains what is wrong", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({ BOT_TOKEN: "nope" })).toThrow(
      /does not look like a Telegram bot token/,
    );
  });

  it("requires an https PUBLIC_URL and a secret in webhook mode", () => {
    expect(() => loadConfig({ BOT_TOKEN: TOKEN, BOT_MODE: "webhook" })).toThrow(
      /PUBLIC_URL.*\n.*WEBHOOK_SECRET/s,
    );
    expect(() => loadConfig({ BOT_TOKEN: TOKEN, PUBLIC_URL: "http://example.com" })).toThrow(
      /https/,
    );
    const config = loadConfig({
      BOT_TOKEN: TOKEN,
      BOT_MODE: "webhook",
      PUBLIC_URL: "https://bot.example.com/",
      WEBHOOK_SECRET: "a".repeat(20),
    });
    expect(config.publicUrl).toBe("https://bot.example.com");
  });

  it("parses lists and treats empty values as unset", () => {
    const config = loadConfig({ BOT_TOKEN: TOKEN, ALLOWED_CHAT_IDS: "-1001, -1002", PORT: "" });
    expect(config.allowedChatIds).toEqual([-1001, -1002]);
    expect(config.http.port).toBe(3000);
    expect(() => loadConfig({ BOT_TOKEN: TOKEN, TIMEZONE: "Mars/Olympus" })).toThrow(/TIMEZONE/);
  });

  it("leaves chats outside ALLOWED_CHAT_IDS", async () => {
    const h = createHarness({ env: { ALLOWED_CHAT_IDS: "-1009999" } });
    await h.send(botAdded());
    expect(h.tg.of("leaveChat")).toEqual([{ chat_id: CHAT.id }]);
  });
});
