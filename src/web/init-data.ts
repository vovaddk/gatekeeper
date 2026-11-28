import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Validation of Telegram Mini App `initData` (https://core.telegram.org/bots/webapps).
 *
 *   data_check_string = every received field except `hash`, as `key=value`, sorted by key,
 *                       joined with "\n"
 *   secret_key        = HMAC_SHA256(key = "WebAppData", message = bot_token)
 *   valid             ⇔ hex(HMAC_SHA256(key = secret_key, message = data_check_string)) == hash
 *
 * Only Telegram (holding the bot token) can produce a valid hash, so a valid `user` field really
 * is the person who opened the Mini App. `auth_date` bounds replay of a leaked initData string.
 */

export interface InitDataUser {
  readonly id: number;
  readonly first_name: string;
  readonly last_name?: string;
  readonly username?: string;
  readonly language_code?: string;
}

export type InitDataResult =
  | {
      readonly ok: true;
      readonly user: InitDataUser;
      readonly authDate: number;
      readonly startParam: string | null;
    }
  | { readonly ok: false; readonly reason: InitDataError };

export type InitDataError =
  "missing_hash" | "bad_hash" | "expired" | "future_auth_date" | "missing_user" | "malformed";

export function secretKey(botToken: string): Buffer {
  return createHmac("sha256", "WebAppData").update(botToken).digest();
}

export function dataCheckString(params: URLSearchParams): string {
  return [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

/** Signs fields the way Telegram does. Used by tests and local tooling, never by the server. */
export function signInitData(fields: Record<string, string>, botToken: string): string {
  const params = new URLSearchParams(fields);
  const hash = createHmac("sha256", secretKey(botToken))
    .update(dataCheckString(params))
    .digest("hex");
  params.set("hash", hash);
  return params.toString();
}

export function validateInitData(
  raw: string,
  botToken: string,
  nowSeconds: number,
  maxAgeSeconds: number,
): InitDataResult {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(raw);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const hash = params.get("hash");
  if (!hash) return { ok: false, reason: "missing_hash" };
  if (!/^[0-9a-f]{64}$/i.test(hash)) return { ok: false, reason: "bad_hash" };

  const expected = createHmac("sha256", secretKey(botToken))
    .update(dataCheckString(params))
    .digest();
  const received = Buffer.from(hash, "hex");
  // Constant-time comparison: no timing oracle for forging the hash byte by byte.
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return { ok: false, reason: "bad_hash" };
  }

  const authDate = Number(params.get("auth_date"));
  if (!Number.isSafeInteger(authDate) || authDate <= 0) return { ok: false, reason: "malformed" };
  if (authDate > nowSeconds + 60) return { ok: false, reason: "future_auth_date" };
  if (nowSeconds - authDate > maxAgeSeconds) return { ok: false, reason: "expired" };

  const userJson = params.get("user");
  if (!userJson) return { ok: false, reason: "missing_user" };
  let user: unknown;
  try {
    user = JSON.parse(userJson);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (
    typeof user !== "object" ||
    user === null ||
    !Number.isSafeInteger((user as { id?: unknown }).id) ||
    typeof (user as { first_name?: unknown }).first_name !== "string"
  ) {
    return { ok: false, reason: "missing_user" };
  }
  return {
    ok: true,
    user: user as InitDataUser,
    authDate,
    startParam: params.get("start_param"),
  };
}
