/**
 * Opens the settings Mini App in a normal browser, without Telegram: a fake Bot API, an
 * in-memory database with some activity, and a stand-in `Telegram.WebApp` carrying initData that
 * is HMAC-signed with a test token (so the real server-side validation runs).
 *
 *   npm run preview:app      → http://localhost:5199/
 */
import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { extractFeatures } from "../src/domain/features.ts";
import { generateDataset } from "../src/eval/dataset.ts";
import { GLOBAL_SCOPE } from "../src/db/model-store.ts";
import { MINI_APP_DIR } from "../src/web/app.ts";
import { signInitData } from "../src/web/init-data.ts";
import {
  ADMIN,
  CHAT,
  NEWBIE,
  OTHER,
  OTHER_CHAT,
  OWNER,
  TOKEN,
  botAdded,
  callback,
  createHarness,
  joined,
  message,
} from "../test/support/harness.ts";

const PORT = Number(process.env.PORT ?? 5199);
const h = createHarness();

// Some history so every panel has something to show.
await h.send(botAdded());
await h.send(botAdded(OTHER_CHAT));
await h.app.services.admins.refresh(CHAT.id);
await h.app.services.admins.refresh(OTHER_CHAT.id);
let i = 0;
for (const m of generateDataset()) {
  if (m.chat !== "general" || i++ > 400) continue;
  h.app.deps.repos.model.train(
    [GLOBAL_SCOPE, CHAT.id],
    extractFeatures(m.input).tokens,
    m.label,
    1,
  );
}
await h.send(joined(OTHER));
const v = h.app.deps.repos.verifications.pendingFor(CHAT.id, OTHER.id)!;
await h.send(callback(OTHER, `cap:${v.id}:${v.answerIndex}`));
await h.send(joined(NEWBIE));
await h.send(message(NEWBIE, "Earn $500 a day, details: https://bit.ly/3xYz9Qa"));
const sample = h.app.deps.repos.samples.latestForMessage(CHAT.id, 100);
if (sample) await h.send(callback(ADMIN, `rv:s:${sample.id}`));

const initData = signInitData(
  { auth_date: String(Math.floor(h.clock.now() / 1000)), user: JSON.stringify(OWNER) },
  TOKEN,
);
const stub = `<script>window.Telegram = { WebApp: { initData: ${JSON.stringify(initData)}, initDataUnsafe: {}, ready() {}, expand() {}, showPopup(p) { alert(p.message); } } };</script>`;
const page = readFileSync(`${MINI_APP_DIR}/index.html`, "utf8")
  .replace(/<script src="https:\/\/telegram\.org[^"]*"><\/script>/, stub)
  .replace('href="./style.css"', 'href="/app/style.css"')
  .replace('src="./app.js"', 'src="/app/app.js"');

const preview = new Hono();
preview.get("/", (c) => c.redirect(`/preview?chat=${CHAT.id}`));
preview.get("/preview", (c) => c.html(page));
preview.all("*", (c) => h.app.web.fetch(c.req.raw));

serve({ fetch: preview.fetch, port: PORT }, () => {
  console.log(
    `Mini App preview: http://localhost:${PORT}/  (signed in as ${OWNER.first_name}, owner of "${CHAT.title}")`,
  );
});
