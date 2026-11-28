# Gatekeeper

A Telegram anti-spam and join-verification bot for groups. Newcomers get a captcha before they
can write. Every message goes through a **hand-written naive Bayes classifier** (per-chat and
global models, trained by admin verdicts) and a **rules engine**. Depending on confidence the bot
deletes, mutes, bans, or reports to the admins with "spam" / "not spam" buttons, and each answer
trains the model. Admins configure everything in a **Mini App**.

TypeScript (strict) · Node 24 · grammY · SQLite (`node:sqlite`) · Hono · Vitest

## Why

Spam bots join groups in waves: they join, wait a little, and post an "easy money" offer, a
crypto airdrop or a dating link. The offer is often obfuscated (`зaрaбoтoк` written with Latin
a/o, zero-width spaces, links hidden behind the word "here") and sometimes has no link at all
("write + in DM"). Keyword filters and plain captchas each catch part of it. Gatekeeper combines
three layers and keeps an audit trail of everything it does:

1. **Captcha at the door**: no human, no messages.
2. **Rules** for what admins never want from strangers: links from newcomers, invite links, mass
   mentions, flood, the same text posted in several groups.
3. **A classifier that learns the chat's own idea of spam** from admins' verdicts, in Ukrainian,
   Russian and English. A crypto traders' group and a city neighbourhood group need different models.

See [`docs/example-flow.md`](docs/example-flow.md) for a step-by-step transcript (captcha, timeout,
spam report, admin verdict, `/check`), generated from a real run of the handlers against a fake
Telegram.

## Features

- **Join verification**: a new member is restricted the moment they join and gets a captcha:
  _pick the emoji_ (default), _simple sum_, or a single _I'm human_ button. A wrong answer costs an
  attempt. When attempts run out or time runs out, the member is removed with **ban + immediate
  unban**, so a real person can rejoin and try again. Members added by an admin skip the captcha.
- **Durable timers**: verification state lives in SQLite, and every timeout is a row in a `jobs`
  table that a scheduler leases. A restart in the middle of a captcha changes nothing; the timeout
  still fires (tested by restarting on the same database file).
- **Spam classifier**: binarised multinomial naive Bayes written from scratch, with Laplace
  smoothing, a temperature for calibration, and an explanation of every score (`/check`).
  Features: normalised word tokens and bigrams, link domains, invite links, URL shorteners,
  hidden links, mentions, channel forwards, inline keyboards, media type, emoji and caps ratios,
  words that mix Latin and Cyrillic, phone numbers, money amounts, and tenure (hours since joining,
  number of earlier messages, captcha status).
- **Per-chat + global models**: a chat's own counts are layered over the global model (weighted
  ×3 by default), so a group's verdicts teach its local vocabulary while new groups start from what
  other groups taught. A group can opt out of the shared model.
- **Rules engine**: links from newcomers (shortened or hidden links score higher), invite links,
  mass mentions, flood (forces a mute), channel forwards and inline-bot buttons from newcomers,
  mixed-script words, a per-chat blocklist, cross-chat duplicates, and shouting. There is an
  allow-list of domains (e.g. `github.com` in a developers' group).
- **Actions by confidence**: rules and the classifier are combined into one score. Thresholds
  (configurable, each can be switched off) decide between report ≥ 50%, delete ≥ 80%, mute ≥ 92%
  and ban ≥ 98.5%. Every action above "none" is reported to the admins (in the group or in a
  separate log chat) with **✅ Spam · ban** and **↩️ Not spam** buttons. "Not spam" lifts the
  mute or ban; changing a verdict later moves the training example to the other class.
- **Admin commands**: `/settings`, `/stats`, `/spam` and `/ham` (as replies, they train too),
  `/check` (why the filter scores a message the way it does), `/trust`, `/untrust`, `/audit`,
  `/help`. Command menus are scoped to chat administrators, in English and Ukrainian.
- **Mini App settings**: captcha, thresholds, rules, blocklist, allowed domains, log chat,
  language, weekly stats, plus model size, 7-day stats and the audit log. The server checks the
  HMAC of Telegram's `initData` on every request and re-checks that the user is a moderator of
  that chat.
- **Audit log** of every action by the bot or an admin (captcha events, deletions, mutes, bans,
  reports, verdicts, settings changes with the changed fields, failed API calls), and a
  **weekly report** every Monday at 09:00 local time.
- **Built for many groups and Telegram's limits**: updates are processed concurrently across
  chats and in order within a chat (`@grammyjs/runner` + `sequentialize`). Outgoing calls are
  queued within Telegram's limits (`transformer-throttler`), and any 429 is waited out
  (`auto-retry`). Durable jobs back off exponentially and are parked as `dead` after 8 attempts.
- **Ops**: long polling for development, webhook with secret-token verification for production,
  zod-validated configuration with readable errors, `/healthz`, graceful shutdown, a multi-stage
  non-root Docker image, and English and Ukrainian texts in the groups.

## Architecture

```mermaid
flowchart LR
  subgraph Telegram
    G[Groups]
    A[Admin's private chat<br/>+ Mini App]
  end
  subgraph Gatekeeper
    direction TB
    W[web/ Hono<br/>webhook · Mini App · /api · healthz] --> B
    P[grammY runner<br/>long polling] --> B
    B[bot/handlers<br/>joins · messages · buttons · commands] --> S
    W --> S
    S[services/<br/>verification · moderation · review<br/>classifier · admins · stats · scheduler] --> D
    S --> DB[(db/ SQLite<br/>model counts · jobs · audit)]
    D[domain/ pure<br/>text · features · bayes · rules<br/>decision · captcha · settings]
  end
  G <--> P
  A <--> W
```

- `src/domain` is pure logic with no I/O: text normalisation, feature extraction, naive Bayes,
  rules, the decision policy, captcha generation, the settings schema, and time zones.
- `src/db` contains plain SQL migrations and small repositories over `node:sqlite`. The
  classifier's counts live in `nb_tokens` / `nb_totals`, and classifying a message reads only the
  rows of that message's features, so the model never has to be loaded into memory.
- `src/services` holds the use cases. They take a `CoreDeps` object (config, `Clock`, RNG,
  logger, repositories, the Bot API).
- `src/bot` turns grammY updates into service calls. `src/web` is the Hono app.
  `src/app.ts` is the composition root shared by `main.ts`, the tests and the demo scripts.
- `src/eval` holds the synthetic dataset generator and the evaluation behind the numbers below.

### A message's way through the pipeline

```mermaid
sequenceDiagram
  autonumber
  actor S as Newcomer
  participant Bot as Gatekeeper
  participant DB as SQLite
  actor Ad as Admin

  S->>Bot: "Earn $500 a day, details here" (link hidden behind "here")
  Bot->>Bot: normalise → features → naive Bayes (chat ⊕ global) + rules
  Note over Bot: classifier 0.83 ⊕ hidden link from newcomer (high)<br/>noisy-OR → 0.97 → mute
  Bot->>S: deleteMessage · restrictChatMember (60 min)
  Bot->>DB: sample + audit (deleted, muted, reported)
  Bot-->>Ad: 🚨 report [✅ Spam · ban] [↩️ Not spam]
  Ad->>Bot: ✅ Spam
  Bot->>S: banChatMember (revoke messages)
  Bot->>DB: train spam into chat + global model · audit verdict
  Bot-->>Ad: report edited: "Marked as spam by …"
```

## How the classifier works

**Normalisation** (`src/domain/text.ts`). NFKC (folds `ｆｒｅｅ` and `𝐟𝐫𝐞𝐞`), removal of
zero-width and bidi characters, lowercasing. A word that mixes Latin and Cyrillic letters is
counted (it is a strong signal on its own) and then **folded into its dominant alphabet**
(`зaрaбoтoк` → `заработок`, `сrурtо` → `crypto`). A `0` between letters becomes `o`, and stretched
letters are squeezed (`FREEEE` → `free`). Stop words are dropped for all three languages. Light
stemming: Cyrillic words lose one inflectional ending and are cut to 6 letters (`заробіток`,
`заробітку`, `заробітки` → one token); English words lose common suffixes.

**Model** (`src/domain/bayes.ts`). Each message is a set of features: words, word bigrams and
`#meta` tokens such as `#dom:bit.ly`, `#hidden-link`, `#age:<1h`, `#mixed`, `#fwd:channel`.

```
log-odds   = log P(spam)/P(ham) + Σ log P(t|spam)/P(t|ham)      over the message's features
P(t|c)     = (n(t,c) + α) / (N(c) + α·|V|)                        α = 0.5
n(t,c)     = w·n_chat(t,c) + n_global(t,c)                        w = 3
P(spam)    = σ(log-odds / T)                                      T = 3
```

Features that no model has seen carry no evidence and are skipped. (Scoring them would push every
new word towards the class with fewer tokens.) The model abstains until it has
`MIN_TRAINING_DOCS` examples of each class; until then the rules work alone.

**Decision** (`src/domain/decision.ts`). The classifier and each rule hit are combined as
independent evidence with a noisy-OR, `1 − Π(1 − pᵢ)`, where a low/medium/high rule counts as
0.25/0.5/0.85. Rules can only raise the score: they encode admin policy that applies however
innocent the words look. The classifier's own share is **capped at 0.95**, because naive Bayes is
notoriously overconfident and words alone should never get someone banned. With the default
thresholds the classifier on its own can at most mute; a ban also needs a strong rule.

**Training** comes only from admin verdicts (report buttons, `/spam`, `/ham`) plus, optionally,
a 1-in-5 sample of clean messages from established members (≥ 7 days, ≥ 20 messages), which teaches
the chat's own model what normal talk looks like. The bot never trains on its own decisions, so a
mistake can't reinforce itself. A verdict trains both the chat's model and the global one; a
changed verdict is untrained first.

## Classifier evaluation

There is no public labelled corpus of Telegram group spam, so the numbers come from a
**synthetic** dataset (`src/eval/dataset.ts`): 3,000 messages in Ukrainian, Russian and English,
built from 14 spam campaigns and 33 kinds of normal messages with random slots, typos, dropped
words and obfuscation. The dataset is built to be hard, with deliberate overlap between the
classes: job posts with salaries and links, people selling things, newcomers introducing
themselves, forwards from news channels and shortened map links are all legitimate, while spam
includes link-less "write + in DM" bait and accounts that waited a week before posting.
Everything is seeded; `npm run eval` reproduces these tables, and the test suite fails if they
get worse.

**Unseen campaigns** is the honest number. It uses a 5-fold split by campaign: every test
message comes from a template the model never saw, in any language, the way a new spam wave would.

|                                | Precision |    Recall |        F1 | False-positive rate |
| ------------------------------ | --------: | --------: | --------: | ------------------: |
| Naive Bayes alone (p ≥ 0.5)    |     91.8% |     95.8% |     93.7% |                4.3% |
| Rules alone (confidence ≥ 0.5) |     91.3% |     63.5% |     73.9% |                2.9% |
| Combined → report (≥ 0.5)      |     88.8% |     96.8% |     92.5% |                6.3% |
| **Combined → delete (≥ 0.8)**  | **96.6%** | **92.9%** | **94.7%** |            **1.6%** |

- Rules alone are precise but miss a third of the spam: everything without a link or a mention.
  That gap is why the classifier exists.
- The report threshold casts a wide net (a person reviews it). Automatic deletion only happens at
  ≥ 0.8, where 1.6% of legitimate messages are affected, mostly newcomers posting a link to a job
  board. Those are reported, and "Not spam" teaches the chat's model.
- By language (combined ≥ 0.5): English 91.6% precision / 99.0% recall, Ukrainian 88.3% / 95.6%,
  Russian 87.6% / 96.7%.

**Learning curve** (unseen campaigns, naive Bayes alone): the classifier is useful after a few
dozen verdicts and levels off around 250.

| Admin verdicts |    30 |    60 |   120 |   250 |   500 |  1000 |
| -------------- | ----: | ----: | ----: | ----: | ----: | ----: |
| F1             | 86.4% | 88.3% | 91.3% | 93.6% | 94.2% | 94.1% |

**Per-chat model**: in a crypto traders' group, normal talk ("sold half my ETH, taking profit",
"airdrop season is over") looks like crypto spam to the global model. Mixing in that chat's own
verdicts (50/50 split of the chat's messages) removes the false positives:

|                                    | Precision | Recall | False-positive rate |
| ---------------------------------- | --------: | -----: | ------------------: |
| Global model only                  |     83.7% | 100.0% |                8.9% |
| Global + this chat's verdicts (×3) |    100.0% | 100.0% |                0.0% |

**Known campaigns**: with a random split, test messages come from campaigns the model was trained
on. Naive Bayes then scores 100% and the combined pipeline at the delete threshold reaches 99.8%
precision and 100% recall. That is the optimistic case of a spam wave already reported by admins,
and on templated data it mostly shows that the model memorises. The full tables are in
[`docs/classifier-eval.md`](docs/classifier-eval.md).

Caveat: synthetic data is cleaner than real chats. Treat these numbers as a regression baseline and
a comparison between approaches, not as a promise about production accuracy.

## Setup

1. **Create the bot** in [@BotFather](https://t.me/BotFather): `/newbot`, then copy the token.
   Privacy mode can stay on, because a bot that is a group admin receives all messages.
2. **Configure**: `cp .env.example .env` and set `BOT_TOKEN`. For the settings Mini App, also set
   `PUBLIC_URL` to an HTTPS address that reaches the bot's port. In development a tunnel works,
   for example `cloudflared tunnel --url http://localhost:3000`.
3. **Run**:

```bash
npm ci
npm run dev                 # long polling, reloads on change, reads .env
# or
npm run build && npm start
# or
docker compose up -d --build
```

4. **Add the bot to a group as an admin** with **Delete messages** and **Ban users**. It greets
   the group and lists the commands. Admins run `/settings` to open the Mini App (the bot sends
   the button privately, so admins need to have pressed Start in the bot's chat once).

For production, set `BOT_MODE=webhook`, `PUBLIC_URL` and a random `WEBHOOK_SECRET`. The bot
registers `PUBLIC_URL/telegram/webhook` itself with `allowed_updates` that include `chat_member`
(needed for joins) and up to 40 parallel connections.

No token yet? These need no Telegram:

```bash
npm run eval                                              # the evaluation tables above
npm run demo:classify -- --newcomer "Earn \$500 a day https://bit.ly/abc"
npm run demo:classify "Кому цікавий заробіток? Пишіть + в лс"
npm run demo:flow                                         # writes docs/example-flow.md
npm run preview:app                                       # the Mini App at http://localhost:5199
```

`preview:app` serves the real Mini App and API against a fake Bot API, with `initData` signed
using a test token. The server-side HMAC check runs exactly as in production.

## Configuration

| Variable                  | Default                | Meaning                                                    |
| ------------------------- | ---------------------- | ---------------------------------------------------------- |
| `BOT_TOKEN`               | — (required)           | Bot token from @BotFather                                  |
| `BOT_MODE`                | `polling`              | `polling` or `webhook`                                     |
| `PUBLIC_URL`              | empty                  | HTTPS base URL for the Mini App (and the webhook)          |
| `WEBHOOK_SECRET`          | —                      | Required in webhook mode; checked on every webhook request |
| `HOST`, `PORT`            | `0.0.0.0`, `3000`      | HTTP server: webhook, Mini App, `/api`, `/healthz`         |
| `DATABASE_PATH`           | `./data/gatekeeper.db` | SQLite file (WAL mode)                                     |
| `ALLOWED_CHAT_IDS`        | empty                  | Comma-separated chat ids; the bot leaves any other group   |
| `TIMEZONE`                | `Europe/Kyiv`          | Weekly report: Monday 09:00 in this zone                   |
| `MIN_TRAINING_DOCS`       | `10`                   | Examples per class before the classifier is used           |
| `CHAT_MODEL_WEIGHT`       | `3`                    | Weight of a chat's own counts over the global model        |
| `RETENTION_DAYS`          | `30`                   | Text of reported messages is erased after this             |
| `INIT_DATA_MAX_AGE_HOURS` | `24`                   | Mini App sessions older than this are rejected             |
| `THROTTLE`                | `true`                 | Outgoing flood control (auto-retry on 429 is always on)    |
| `SCHEDULER_POLL_MS`       | `2000`                 | Job queue poll interval                                    |
| `LOG_LEVEL`               | `info`                 | pino level                                                 |

Per-chat settings (captcha, thresholds, rules, log chat, language, weekly report) are made in the
Mini App and stored as validated JSON per chat.

## Commands

All group commands are for **moderators**: the creator, or admins with the _Ban users_ right.
Anonymous admins are recognised too. The admin list is cached for 10 minutes and refreshed as
soon as someone is promoted or demoted.

| Command              | Effect                                                                                 |
| -------------------- | -------------------------------------------------------------------------------------- |
| `/settings`          | Sends the Mini App button to you privately                                             |
| `/stats [days]`      | Activity report (default 7 days)                                                       |
| `/spam` (reply)      | Delete, ban with message revocation, train "spam"                                      |
| `/ham` (reply)       | Train "not spam"                                                                       |
| `/check` (reply)     | Confidence, classifier probability, strongest features with weights, rules, the action |
| `/trust`, `/untrust` | Exempt a member from the filters, or end the exemption                                 |
| `/audit`             | The last 10 audit entries                                                              |
| `/help`              | What the bot does                                                                      |

In a private chat: `/start`, `/settings` (pick a group), `/help`.

## Testing

```bash
npm test          # 112 tests, ~12 seconds, no network
npm run lint      # ESLint with type-checked rules
npm run typecheck
```

- **Classifier**: the evaluation runs inside the suite with floors on precision, recall and
  false-positive rate. Unit tests cover naive Bayes (abstaining, untraining, unseen tokens,
  temperature, per-chat layering), and a check that the SQLite store and the in-memory model give
  **the same probability to 12 decimal places**.
- **Text and features**: invisible characters, NFKC, homoglyph folding, stemming in three
  languages, links with and without a scheme (but not `node.js`), `t . me` obfuscation, invite
  links, hidden links, mentions, registrable domains.
- **Rules and decisions**: every rule, newcomer logic, allow-listed domains, the noisy-OR, the
  threshold mapping, forced mutes, and "never ban on the classifier alone".
- **Captcha flow with a mocked Bot API**: the real app on SQLite, a fake Telegram installed as
  the innermost API transformer (so `auto-retry` and the throttler run for real), synthetic
  `Update`s through `bot.handleUpdate`, and a manual clock. Covered: restrict → captcha →
  pass/fail/timeout, presses by other users, late presses, duplicate join updates, admin-added
  members, the mode variants, a failed `restrict` leaving no captcha behind, **a restart on the
  same database file**, a kick retried after a Bot API error, and a retried old job that
  **never kicks a member who rejoined and passed** in the meantime.
- **Moderation**: delete and report, verdict buttons (moderators only, idempotent, flip with
  unban), flood → mute, `/spam`, commands from non-admins still moderated, edited messages, the
  log chat, missing rights, a **429 waited out by auto-retry**, and 12 spam messages across 3
  groups at once through the real throttler.
- **Mini App auth and API**: initData validation (a valid signature; an independent
  re-implementation of Telegram's algorithm; tampered, added and foreign-token fields;
  stale/future dates; malformed input), 401/403/404/422 paths, moderators only (an admin without
  the ban right is refused), the log-chat ownership check, the audit trail of changes, the CSP on
  the static files, and the webhook secret.
- **Jobs, stats, config**: lease exclusivity and expiry, backoff, dead jobs, weekly report
  rescheduling, retention purge, cleanup when the bot is removed, env validation.

## Security notes

- **Mini App**: every API call carries `initData`. Its HMAC-SHA256 is checked with the
  `WebAppData`-derived key and compared in constant time, `auth_date` is bounded, and the user
  must be a moderator of the chat in question (a live check, cached for 10 minutes). Reports can
  only be redirected to a log chat that the same person moderates; otherwise an admin of one
  group could make the bot post into another. Static files are served with a strict CSP:
  `script-src 'self' https://telegram.org`, no inline scripts, `frame-ancestors` limited to
  Telegram. Subresource Integrity is not used on `telegram-web-app.js` because Telegram updates
  that unversioned file in place. The UI builds its DOM with `textContent` only.
- **Commands are not a loophole**: every group message is moderated before command routing, so
  `/help <spam>` from a stranger is filtered like any other message.
- Verdict buttons check that the person pressing is a moderator of the reported message's chat,
  not of the chat where the report was posted.
- Webhook requests must carry `X-Telegram-Bot-Api-Secret-Token`. Secrets come only from the
  environment, the logger redacts token fields, and `.env` is git-ignored.
- All SQL is parameterised. User text in HTML messages is escaped.
- **Privacy**: individual messages are not stored, only a daily counter. The text of reported
  messages is kept for review and erased after `RETENTION_DAYS`; the extracted features stay so
  a verdict can still be reversed. Verdicts feed the global model shared by every group on the
  same bot instance; a group can stop _using_ it, but its verdicts still count towards it.

## Project structure

```
gatekeeper/
├── src/
│   ├── domain/      # pure: text, features, bayes, rules, decision, captcha, settings, time, trackers
│   ├── db/          # database (migrations runner), repositories, model store
│   ├── services/    # verification, moderation, review, classifier, admins, stats, scheduler, chat lifecycle
│   ├── bot/         # grammY handlers: joins, messages, buttons, commands
│   ├── web/         # Hono: webhook, Mini App, /api, initData validation
│   ├── eval/        # synthetic dataset and evaluation
│   ├── i18n.ts      # English and Ukrainian group texts (typed)
│   ├── app.ts       # composition root
│   ├── config.ts    # zod env schema
│   └── main.ts      # process entry: polling/webhook, scheduler, graceful shutdown
├── public/app/      # the Mini App (HTML, CSS, plain JS, no build step)
├── migrations/      # plain SQL
├── test/            # domain, eval, bot (handler-level), services, web; support/harness.ts
├── scripts/         # evaluate, demo-classify, demo-flow, preview-app
├── docs/            # classifier-eval.md, example-flow.md (generated)
├── Dockerfile · docker-compose.yml · .github/workflows/ci.yml
```

## Known limitations

- The flood and cross-chat duplicate counters are in memory, per process. The job queue is safe
  with several processes, but one process should own the bot.
- Messages sent as a channel (`sender_chat`) are not moderated, because restricting a channel
  sender needs `banChatSenderChat`.
- Joins are detected from `chat_member` updates, which Telegram sends only when the bot is an
  admin. That is also when the bot can restrict anyone.
- Join requests (`chat_join_request`) are not verified in private chat before approval; the
  captcha happens after joining.
- A member who joined before the bot was added counts as established, since their join date is
  unknown.
- The evaluation uses synthetic data (see the caveat above).

## License

[MIT](LICENSE) © Vova Dudnyk
