import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { dataCheckString, signInitData, validateInitData } from "../../src/web/init-data.ts";

const TOKEN = "123456789:AAEhBP0av28T0kSqxZMS-yjcNMWJ5U1sdM0";
const NOW = 1_800_000_000;
const DAY = 86_400;
const user = JSON.stringify({ id: 1001, first_name: "Olena", username: "olena_admin" });

function signed(fields: Record<string, string> = {}, token = TOKEN): string {
  return signInitData(
    { auth_date: String(NOW - 60), query_id: "AAHdF6IQ", user, ...fields },
    token,
  );
}

describe("Mini App initData validation", () => {
  it("accepts data signed with the bot token", () => {
    const result = validateInitData(signed({ start_param: "-1001" }), TOKEN, NOW, DAY);
    expect(result).toMatchObject({
      ok: true,
      user: { id: 1001 },
      authDate: NOW - 60,
      startParam: "-1001",
    });
  });

  it("follows Telegram's algorithm exactly (independent re-implementation)", () => {
    const raw = signed();
    const params = new URLSearchParams(raw);
    const secret = createHmac("sha256", "WebAppData").update(TOKEN).digest();
    const check = [...params]
      .filter(([k]) => k !== "hash")
      .sort()
      .map(([k, v]) => `${k}=${v}`)
      .join("\n");
    expect(dataCheckString(params)).toBe(check);
    expect(params.get("hash")).toBe(createHmac("sha256", secret).update(check).digest("hex"));
  });

  it("rejects a tampered field", () => {
    const params = new URLSearchParams(signed());
    params.set("user", JSON.stringify({ id: 666, first_name: "Mallory" }));
    expect(validateInitData(params.toString(), TOKEN, NOW, DAY)).toEqual({
      ok: false,
      reason: "bad_hash",
    });
  });

  it("rejects an added field (e.g. a forged start_param)", () => {
    const raw = `${signed()}&start_param=-1009999`;
    expect(validateInitData(raw, TOKEN, NOW, DAY)).toEqual({ ok: false, reason: "bad_hash" });
  });

  it("rejects data signed with another bot's token", () => {
    const other = "987654321:BBEhBP0av28T0kSqxZMS-yjcNMWJ5U1sdM9";
    expect(validateInitData(signed({}, other), TOKEN, NOW, DAY)).toEqual({
      ok: false,
      reason: "bad_hash",
    });
  });

  it("rejects stale and future auth dates", () => {
    expect(validateInitData(signed({ auth_date: String(NOW - 2 * DAY) }), TOKEN, NOW, DAY)).toEqual(
      {
        ok: false,
        reason: "expired",
      },
    );
    expect(validateInitData(signed({ auth_date: String(NOW + 3600) }), TOKEN, NOW, DAY)).toEqual({
      ok: false,
      reason: "future_auth_date",
    });
  });

  it("rejects missing or malformed pieces", () => {
    expect(validateInitData("auth_date=1&user=%7B%7D", TOKEN, NOW, DAY)).toEqual({
      ok: false,
      reason: "missing_hash",
    });
    expect(validateInitData("hash=zz", TOKEN, NOW, DAY)).toEqual({ ok: false, reason: "bad_hash" });
    expect(
      validateInitData(signInitData({ auth_date: String(NOW) }, TOKEN), TOKEN, NOW, DAY),
    ).toEqual({
      ok: false,
      reason: "missing_user",
    });
    expect(
      validateInitData(
        signInitData({ auth_date: String(NOW), user: "{bad" }, TOKEN),
        TOKEN,
        NOW,
        DAY,
      ),
    ).toEqual({
      ok: false,
      reason: "malformed",
    });
  });
});
