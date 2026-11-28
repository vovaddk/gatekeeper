import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { DEFAULT_SETTINGS, applySettingsPatch, diffSettings } from "../domain/settings.ts";
import { isHealthy } from "../db/database.ts";
import type { CoreDeps } from "../services/deps.ts";
import type { Services } from "../services/index.ts";
import { type InitDataUser, validateInitData } from "./init-data.ts";

export const MINI_APP_DIR = fileURLToPath(new URL("../../public/app/", import.meta.url));

type Env = { Variables: { user: InitDataUser } };

const STATIC_FILES: Readonly<Record<string, string>> = {
  "index.html": "text/html; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "style.css": "text/css; charset=utf-8",
};

const CSP = [
  "default-src 'none'",
  "script-src 'self' https://telegram.org",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors https://web.telegram.org https://*.telegram.org",
].join("; ");

export interface WebOptions {
  /** grammY webhook handler (`webhookCallback(bot, "hono", …)`); omitted in polling mode. */
  readonly webhook?: (c: Context) => Promise<Response>;
  readonly webhookPath?: string;
  readonly miniAppDir?: string;
}

/** `Authorization: tma <initData>` → the verified Telegram user, or 401. */
export function miniAppAuth(deps: CoreDeps): MiddlewareHandler<Env> {
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const match = /^tma (.+)$/.exec(header);
    if (!match?.[1]) return c.json({ error: "missing init data" }, 401);
    const result = validateInitData(
      match[1],
      deps.config.botToken,
      Math.floor(deps.clock.now() / 1000),
      deps.config.initDataMaxAgeSeconds,
    );
    if (!result.ok) return c.json({ error: `invalid init data: ${result.reason}` }, 401);
    c.set("user", result.user);
    await next();
  };
}

export function createWebApp(
  deps: CoreDeps,
  services: Services,
  options: WebOptions = {},
): Hono<Env> {
  const app = new Hono<Env>();
  const { repos, clock } = deps;

  app.get("/healthz", (c) => {
    const ok = isHealthy(deps.db);
    return c.json({ ok }, ok ? 200 : 503);
  });

  if (options.webhook) {
    app.post(options.webhookPath ?? "/telegram/webhook", (c) => options.webhook!(c));
  }

  // ── Mini App static files (no build step; read once) ──────────────────────
  const dir = options.miniAppDir ?? MINI_APP_DIR;
  const files = new Map<string, string>();
  for (const name of Object.keys(STATIC_FILES)) {
    try {
      files.set(name, readFileSync(`${dir}/${name}`, "utf8"));
    } catch {
      deps.logger.warn({ name }, "mini app file missing");
    }
  }
  const serve = (name: string) => (c: Context) => {
    const body = files.get(name);
    if (body === undefined) return c.notFound();
    c.header("Content-Type", STATIC_FILES[name] ?? "text/plain");
    c.header("Content-Security-Policy", CSP);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cache-Control", "no-cache");
    return c.body(body);
  };
  app.get("/app", (c) => c.redirect("/app/"));
  app.get("/app/", serve("index.html"));
  app.get("/app/app.js", serve("app.js"));
  app.get("/app/style.css", serve("style.css"));

  // ── Settings API ──────────────────────────────────────────────────────────
  const api = new Hono<Env>();
  api.use("*", miniAppAuth(deps));

  /** Parses `:id` and checks that the caller moderates that chat (live check, cached ≤ 10 min). */
  const guard = async (chatIdParam: string, userId: number) => {
    const chatId = Number(chatIdParam);
    if (!Number.isSafeInteger(chatId)) return { error: "bad chat id", status: 400 as const };
    const chat = repos.chats.get(chatId);
    if (!chat?.active) return { error: "unknown chat", status: 404 as const };
    if (!(await services.admins.isModerator(chatId, userId))) {
      return { error: "you are not a moderator of this chat", status: 403 as const };
    }
    return { chat };
  };

  api.get("/chats", (c) => c.json({ chats: repos.chats.chatsModeratedBy(c.get("user").id) }));

  api.get("/chats/:id", async (c) => {
    const user = c.get("user");
    const result = await guard(c.req.param("id"), user.id);
    if ("error" in result) return c.json({ error: result.error }, result.status);
    const { chat } = result;
    return c.json({
      chat: { id: chat.id, title: chat.title, botCanModerate: chat.botCanModerate },
      settings: chat.settings,
      defaults: DEFAULT_SETTINGS,
      model: services.stats.modelSummary(chat.id),
      stats: services.stats.collect(chat.id, 7),
      logChats: repos.chats.chatsModeratedBy(user.id).filter((x) => x.id !== chat.id),
    });
  });

  api.put("/chats/:id/settings", bodyLimit({ maxSize: 32 * 1024 }), async (c) => {
    const user = c.get("user");
    const result = await guard(c.req.param("id"), user.id);
    if ("error" in result) return c.json({ error: result.error }, result.status);
    const { chat } = result;
    let patch: unknown;
    try {
      patch = await c.req.json();
    } catch {
      return c.json({ error: "body must be JSON" }, 400);
    }
    const applied = applySettingsPatch(chat.settings, patch);
    if (!applied.ok) return c.json({ error: "invalid settings", issues: applied.errors }, 422);
    const next = applied.settings;

    // Reports may only be redirected to a chat the same person moderates; otherwise an admin of
    // group A could make the bot post into group B.
    if (next.logChatId !== null && next.logChatId !== chat.settings.logChatId) {
      const target = repos.chats.get(next.logChatId);
      if (!target?.active || !(await services.admins.isModerator(next.logChatId, user.id))) {
        return c.json(
          {
            error: "invalid settings",
            issues: [
              {
                path: "logChatId",
                message: "you must moderate the log chat, and the bot must be in it",
              },
            ],
          },
          422,
        );
      }
    }

    const changed = diffSettings(chat.settings, next);
    if (changed.length > 0) {
      repos.chats.saveSettings(chat.id, next, clock.now());
      repos.audit.log({
        chatId: chat.id,
        at: clock.now(),
        actor: "admin",
        actorId: user.id,
        action: "settings_changed",
        details: { changed },
      });
    }
    return c.json({ settings: next, changed });
  });

  api.get("/chats/:id/audit", async (c) => {
    const user = c.get("user");
    const result = await guard(c.req.param("id"), user.id);
    if ("error" in result) return c.json({ error: result.error }, result.status);
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 50) || 50));
    return c.json({ entries: repos.audit.recent(result.chat.id, limit) });
  });

  app.route("/api", api);
  app.notFound((c) => c.json({ error: "not found" }, 404));
  return app;
}
