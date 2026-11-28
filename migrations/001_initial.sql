-- Gatekeeper schema. All timestamps are Unix epoch milliseconds.

CREATE TABLE chats (
  id                  INTEGER PRIMARY KEY,               -- Telegram chat id (-100…)
  title               TEXT    NOT NULL DEFAULT '',
  active              INTEGER NOT NULL DEFAULT 1,        -- 0 once the bot is removed
  bot_can_moderate    INTEGER NOT NULL DEFAULT 0,        -- bot has delete + restrict rights
  settings            TEXT    NOT NULL DEFAULT '{}',     -- JSON, merged over defaults on read
  admins_refreshed_at INTEGER,                           -- last getChatAdministrators
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);

-- Cached admin list per chat (refreshed with a TTL and on chat_member changes).
CREATE TABLE chat_admins (
  chat_id      INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL,
  can_moderate INTEGER NOT NULL,                         -- creator, or admin with can_restrict_members
  PRIMARY KEY (chat_id, user_id)
);
CREATE INDEX chat_admins_user ON chat_admins(user_id);

CREATE TABLE members (
  chat_id       INTEGER NOT NULL,
  user_id       INTEGER NOT NULL,
  first_seen_at INTEGER NOT NULL,
  joined_at     INTEGER,                                 -- NULL: joined before the bot could see it
  verified_at   INTEGER,
  message_count INTEGER NOT NULL DEFAULT 0,
  trusted       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_id, user_id)
) WITHOUT ROWID;

CREATE TABLE verifications (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id      INTEGER NOT NULL,
  user_id      INTEGER NOT NULL,
  user_name    TEXT    NOT NULL,
  mode         TEXT    NOT NULL CHECK (mode IN ('button', 'emoji', 'math')),
  prompt       TEXT    NOT NULL,                         -- e.g. "7 + 5" or the target emoji
  options      TEXT    NOT NULL,                         -- JSON array of button labels
  answer_index INTEGER NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL,
  message_id   INTEGER,                                  -- the captcha message in the group
  status       TEXT    NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'passed', 'failed', 'expired', 'cancelled')),
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  resolved_at  INTEGER
);
CREATE UNIQUE INDEX verifications_one_pending ON verifications(chat_id, user_id)
  WHERE status = 'pending';

-- Durable job queue: captcha timeouts, delayed deletes, weekly stats, maintenance.
CREATE TABLE jobs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  type         TEXT    NOT NULL,
  chat_id      INTEGER,
  payload      TEXT    NOT NULL DEFAULT '{}',
  run_at       INTEGER NOT NULL,
  dedupe_key   TEXT    UNIQUE,
  attempts     INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER,
  last_error   TEXT,
  status       TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dead')),
  created_at   INTEGER NOT NULL
);
CREATE INDEX jobs_due ON jobs(status, run_at);
CREATE INDEX jobs_chat ON jobs(chat_id, type);

-- Naive Bayes counts. scope = chat id for a per-chat model, 0 for the global model.
CREATE TABLE nb_tokens (
  scope INTEGER NOT NULL,
  token TEXT    NOT NULL,
  spam  INTEGER NOT NULL DEFAULT 0,
  ham   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, token)
) WITHOUT ROWID;

CREATE TABLE nb_totals (
  scope       INTEGER PRIMARY KEY,
  spam_docs   INTEGER NOT NULL DEFAULT 0,
  ham_docs    INTEGER NOT NULL DEFAULT 0,
  spam_tokens INTEGER NOT NULL DEFAULT 0,
  ham_tokens  INTEGER NOT NULL DEFAULT 0,
  vocab       INTEGER NOT NULL DEFAULT 0
);

-- Messages the pipeline acted on or reported; the unit of admin feedback.
CREATE TABLE samples (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id           INTEGER NOT NULL,
  user_id           INTEGER NOT NULL,
  user_name         TEXT    NOT NULL,
  message_id        INTEGER NOT NULL,
  text              TEXT,                                -- NULL after the retention purge
  tokens            TEXT    NOT NULL,                    -- JSON array of classifier features
  p_spam            REAL,                                -- NULL when the model was not ready
  confidence        REAL    NOT NULL,
  signals           TEXT    NOT NULL,                    -- JSON array of rule hits
  action            TEXT    NOT NULL,                    -- report | delete | mute | ban
  verdict           TEXT    CHECK (verdict IN ('spam', 'ham')),
  verdict_by        INTEGER,
  verdict_at        INTEGER,
  trained_label     TEXT    CHECK (trained_label IN ('spam', 'ham')),
  report_chat_id    INTEGER,
  report_message_id INTEGER,
  created_at        INTEGER NOT NULL
);
CREATE INDEX samples_chat_created ON samples(chat_id, created_at);
CREATE INDEX samples_message ON samples(chat_id, message_id);

CREATE TABLE audit_log (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id        INTEGER NOT NULL,
  at             INTEGER NOT NULL,
  actor          TEXT    NOT NULL CHECK (actor IN ('bot', 'admin', 'system')),
  actor_id       INTEGER,
  action         TEXT    NOT NULL,
  target_user_id INTEGER,
  sample_id      INTEGER,
  details        TEXT    NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_chat_at ON audit_log(chat_id, at);

-- Scanned-message counter for stats (individual messages are not stored).
CREATE TABLE daily_counters (
  chat_id  INTEGER NOT NULL,
  day      TEXT    NOT NULL,                             -- YYYY-MM-DD (UTC)
  messages INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_id, day)
) WITHOUT ROWID;
