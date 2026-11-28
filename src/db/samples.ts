import type { Label } from "../domain/bayes.ts";
import type { Action } from "../domain/decision.ts";
import type { RuleHit } from "../domain/rules.ts";
import type { Db } from "./database.ts";

export interface Sample {
  readonly id: number;
  readonly chatId: number;
  readonly userId: number;
  readonly userName: string;
  readonly messageId: number;
  readonly text: string | null;
  readonly tokens: readonly string[];
  readonly pSpam: number | null;
  readonly confidence: number;
  readonly signals: readonly RuleHit[];
  readonly action: Action;
  readonly verdict: Label | null;
  readonly verdictBy: number | null;
  readonly trainedLabel: Label | null;
  readonly reportChatId: number | null;
  readonly reportMessageId: number | null;
  readonly createdAt: number;
}

interface Raw {
  id: number;
  chat_id: number;
  user_id: number;
  user_name: string;
  message_id: number;
  text: string | null;
  tokens: string;
  p_spam: number | null;
  confidence: number;
  signals: string;
  action: Action;
  verdict: Label | null;
  verdict_by: number | null;
  trained_label: Label | null;
  report_chat_id: number | null;
  report_message_id: number | null;
  created_at: number;
}

function toSample(raw: Raw): Sample {
  return {
    id: raw.id,
    chatId: raw.chat_id,
    userId: raw.user_id,
    userName: raw.user_name,
    messageId: raw.message_id,
    text: raw.text,
    tokens: JSON.parse(raw.tokens) as string[],
    pSpam: raw.p_spam,
    confidence: raw.confidence,
    signals: JSON.parse(raw.signals) as RuleHit[],
    action: raw.action,
    verdict: raw.verdict,
    verdictBy: raw.verdict_by,
    trainedLabel: raw.trained_label,
    reportChatId: raw.report_chat_id,
    reportMessageId: raw.report_message_id,
    createdAt: raw.created_at,
  };
}

export interface NewSample {
  readonly chatId: number;
  readonly userId: number;
  readonly userName: string;
  readonly messageId: number;
  readonly text: string;
  readonly tokens: readonly string[];
  readonly pSpam: number | null;
  readonly confidence: number;
  readonly signals: readonly RuleHit[];
  readonly action: Action;
  readonly now: number;
}

export class SamplesRepo {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  insert(s: NewSample): Sample {
    const raw = this.#db
      .prepare(
        `INSERT INTO samples (chat_id, user_id, user_name, message_id, text, tokens, p_spam, confidence, signals, action, created_at)
         VALUES (:chatId, :userId, :userName, :messageId, :text, :tokens, :pSpam, :confidence, :signals, :action, :now)
         RETURNING *`,
      )
      .get({
        chatId: s.chatId,
        userId: s.userId,
        userName: s.userName,
        messageId: s.messageId,
        text: s.text,
        tokens: JSON.stringify(s.tokens),
        pSpam: s.pSpam,
        confidence: s.confidence,
        signals: JSON.stringify(s.signals),
        action: s.action,
        now: s.now,
      }) as unknown as Raw;
    return toSample(raw);
  }

  get(id: number): Sample | null {
    const raw = this.#db.prepare("SELECT * FROM samples WHERE id = ?").get(id) as Raw | undefined;
    return raw ? toSample(raw) : null;
  }

  latestForMessage(chatId: number, messageId: number): Sample | null {
    const raw = this.#db
      .prepare(
        "SELECT * FROM samples WHERE chat_id = ? AND message_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(chatId, messageId) as Raw | undefined;
    return raw ? toSample(raw) : null;
  }

  setReport(id: number, chatId: number, messageId: number): void {
    this.#db
      .prepare("UPDATE samples SET report_chat_id = ?, report_message_id = ? WHERE id = ?")
      .run(chatId, messageId, id);
  }

  /** Records an admin verdict. Returns false if the same verdict was already recorded. */
  setVerdict(id: number, verdict: Label, by: number, now: number): boolean {
    return (
      this.#db
        .prepare(
          "UPDATE samples SET verdict = ?, verdict_by = ?, verdict_at = ? WHERE id = ? AND verdict IS NOT ?",
        )
        .run(verdict, by, now, id, verdict).changes === 1
    );
  }

  setTrainedLabel(id: number, label: Label | null): void {
    this.#db.prepare("UPDATE samples SET trained_label = ? WHERE id = ?").run(label, id);
  }

  /** Privacy: forgets message text after the retention period. Returns rows changed. */
  purgeTextBefore(before: number): number {
    return Number(
      this.#db
        .prepare("UPDATE samples SET text = NULL WHERE created_at < ? AND text IS NOT NULL")
        .run(before).changes,
    );
  }
}
