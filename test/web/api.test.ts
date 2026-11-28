import { beforeEach, describe, expect, it } from "vitest";
import { signInitData } from "../../src/web/init-data.ts";
import {
  ADMIN,
  CHAT,
  type Harness,
  MEMBER,
  OTHER_CHAT,
  OWNER,
  TOKEN,
  botAdded,
  createHarness,
} from "../support/harness.ts";
import type { User } from "grammy/types";

function auth(h: Harness, user: User): Record<string, string> {
  const initData = signInitData(
    { auth_date: String(Math.floor(h.clock.now() / 1000)), user: JSON.stringify(user) },
    TOKEN,
  );
  return { Authorization: `tma ${initData}`, "Content-Type": "application/json" };
}

describe("HTTP: Mini App API, static files, health, webhook", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.send(botAdded());
  });

  it("requires valid init data", async () => {
    expect((await h.app.web.request(`/api/chats/${CHAT.id}`)).status).toBe(401);
    const forged = await h.app.web.request(`/api/chats/${CHAT.id}`, {
      headers: {
        Authorization: "tma user=%7B%22id%22%3A1001%7D&auth_date=1&hash=" + "0".repeat(64),
      },
    });
    expect(forged.status).toBe(401);
  });

  it("serves a chat's settings to its moderators only", async () => {
    const ok = await h.app.web.request(`/api/chats/${CHAT.id}`, { headers: auth(h, OWNER) });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      chat: { title: string };
      settings: { captcha: { mode: string } };
    };
    expect(body.chat.title).toBe("Kyiv Devs");
    expect(body.settings.captcha.mode).toBe("emoji");

    const member = await h.app.web.request(`/api/chats/${CHAT.id}`, { headers: auth(h, MEMBER) });
    expect(member.status).toBe(403);
    const unknown = await h.app.web.request(`/api/chats/-100777`, { headers: auth(h, OWNER) });
    expect(unknown.status).toBe(404);
  });

  it("an admin without the restrict right is not a moderator", async () => {
    const admins = h.tg.admins.get(CHAT.id)!;
    h.tg.admins.set(CHAT.id, [
      ...admins.filter((a) => a.user.id !== ADMIN.id),
      { status: "administrator", user: ADMIN, can_restrict_members: false } as never,
    ]);
    h.app.services.admins.invalidate(CHAT.id);
    const res = await h.app.web.request(`/api/chats/${CHAT.id}`, { headers: auth(h, ADMIN) });
    expect(res.status).toBe(403);
  });

  it("saves a valid patch and writes the audit log", async () => {
    const res = await h.app.web.request(`/api/chats/${CHAT.id}/settings`, {
      method: "PUT",
      headers: auth(h, ADMIN),
      body: JSON.stringify({
        captcha: { mode: "math", timeoutSeconds: 60 },
        thresholds: { ban: null },
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      changed: ["captcha.mode", "captcha.timeoutSeconds", "thresholds.ban"],
    });
    const saved = h.app.deps.repos.chats.settings(CHAT.id);
    expect(saved.captcha).toMatchObject({ mode: "math", timeoutSeconds: 60 });
    expect(saved.thresholds.ban).toBeNull();
    const entry = h.app.deps.repos.audit.recent(CHAT.id, 1)[0]!;
    expect(entry).toMatchObject({ action: "settings_changed", actor: "admin", actorId: ADMIN.id });
  });

  it("rejects invalid settings with readable issues", async () => {
    const res = await h.app.web.request(`/api/chats/${CHAT.id}/settings`, {
      method: "PUT",
      headers: auth(h, OWNER),
      body: JSON.stringify({ thresholds: { report: 0.9, delete: 0.5 } }),
    });
    expect(res.status).toBe(422);
    const body = (await res.json()) as { issues: { path: string }[] };
    expect(body.issues[0]!.path).toBe("thresholds.delete");
    const notJson = await h.app.web.request(`/api/chats/${CHAT.id}/settings`, {
      method: "PUT",
      headers: auth(h, OWNER),
      body: "{nope",
    });
    expect(notJson.status).toBe(400);
  });

  it("only lets reports go to a chat the same person moderates", async () => {
    const put = (logChatId: number) =>
      h.app.web.request(`/api/chats/${CHAT.id}/settings`, {
        method: "PUT",
        headers: auth(h, OWNER),
        body: JSON.stringify({ logChatId }),
      });
    expect((await put(OTHER_CHAT.id)).status).toBe(422); // the bot isn't in that chat yet
    await h.send(botAdded(OTHER_CHAT));
    expect((await put(OTHER_CHAT.id)).status).toBe(200);
    h.tg.admins.set(
      OTHER_CHAT.id,
      h.tg.admins.get(OTHER_CHAT.id)!.filter((a) => a.user.id !== OWNER.id),
    );
    h.app.services.admins.invalidate(OTHER_CHAT.id);
    await h.app.web.request(`/api/chats/${CHAT.id}/settings`, {
      method: "PUT",
      headers: auth(h, OWNER),
      body: JSON.stringify({ logChatId: null }),
    });
    expect((await put(OTHER_CHAT.id)).status).toBe(422); // no longer an admin there
  });

  it("lists the caller's chats and the audit log", async () => {
    await h.app.services.admins.refresh(CHAT.id);
    const chats = await h.app.web.request("/api/chats", { headers: auth(h, OWNER) });
    expect(await chats.json()).toEqual({ chats: [{ id: CHAT.id, title: "Kyiv Devs" }] });
    const audit = await h.app.web.request(`/api/chats/${CHAT.id}/audit?limit=5`, {
      headers: auth(h, OWNER),
    });
    const body = (await audit.json()) as { entries: { action: string }[] };
    expect(body.entries.map((e) => e.action)).toContain("bot_added");
  });

  it("serves the Mini App with a strict CSP, and a health check", async () => {
    const page = await h.app.web.request("/app/");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain(
      "script-src 'self' https://telegram.org",
    );
    expect(await page.text()).toContain("telegram-web-app.js");
    expect((await h.app.web.request("/app/app.js")).headers.get("content-type")).toContain(
      "javascript",
    );
    expect(await (await h.app.web.request("/healthz")).json()).toEqual({ ok: true });
  });

  it("in webhook mode, accepts updates only with the secret token", async () => {
    const w = createHarness({
      env: { BOT_MODE: "webhook", WEBHOOK_SECRET: "s3cret-s3cret-s3cret" },
    });
    const update = JSON.stringify({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1,
        chat: { id: 5, type: "private", first_name: "A" },
        from: { id: 5, is_bot: false, first_name: "A" },
        text: "/help",
        entities: [{ type: "bot_command", offset: 0, length: 5 }],
      },
    });
    const wrong = await w.app.web.request("/telegram/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "nope" },
      body: update,
    });
    expect(wrong.status).toBe(401);
    const right = await w.app.web.request("/telegram/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Telegram-Bot-Api-Secret-Token": "s3cret-s3cret-s3cret",
      },
      body: update,
    });
    expect(right.status).toBe(200);
    expect(w.tg.of("sendMessage")[0]?.chat_id).toBe(5);
  });
});
