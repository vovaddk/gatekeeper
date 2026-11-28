import {
  EMPTY_TOTALS,
  type Label,
  type ModelLayer,
  type TokenCounts,
  type Totals,
} from "../domain/bayes.ts";
import { type Db, transaction } from "./database.ts";

/** Scope 0 is the global model; any other scope is a chat id. */
export const GLOBAL_SCOPE = 0;

interface RawTotals {
  spam_docs: number;
  ham_docs: number;
  spam_tokens: number;
  ham_tokens: number;
  vocab: number;
}

/**
 * Naive Bayes counts in SQLite. Classification only reads the rows for the message's own
 * features (one indexed query per layer), so the model can grow without being loaded into memory.
 */
export class ModelStore {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  totals(scope: number): Totals {
    const raw = this.#db.prepare("SELECT * FROM nb_totals WHERE scope = ?").get(scope) as
      RawTotals | undefined;
    if (!raw) return EMPTY_TOTALS;
    return {
      spamDocs: raw.spam_docs,
      hamDocs: raw.ham_docs,
      spamTokens: raw.spam_tokens,
      hamTokens: raw.ham_tokens,
      vocab: raw.vocab,
    };
  }

  layer(scope: number, features: readonly string[], weight: number): ModelLayer {
    const unique = [...new Set(features)];
    const counts = new Map<string, TokenCounts>();
    // Chunked IN (...) lists stay well under SQLite's parameter limit.
    for (let i = 0; i < unique.length; i += 500) {
      const chunk = unique.slice(i, i + 500);
      const rows = this.#db
        .prepare(
          `SELECT token, spam, ham FROM nb_tokens WHERE scope = ? AND token IN (${chunk.map(() => "?").join(",")})`,
        )
        .all(scope, ...chunk) as { token: string; spam: number; ham: number }[];
      for (const row of rows) counts.set(row.token, { spam: row.spam, ham: row.ham });
    }
    return { totals: this.totals(scope), counts, weight };
  }

  /** Adds (`delta = 1`) or removes (`delta = -1`) one document in each of `scopes`. */
  train(scopes: readonly number[], features: readonly string[], label: Label, delta: 1 | -1): void {
    const unique = [...new Set(features)];
    const column = label === "spam" ? "spam" : "ham";
    transaction(this.#db, () => {
      for (const scope of scopes) {
        this.#db
          .prepare("INSERT INTO nb_totals (scope) VALUES (?) ON CONFLICT(scope) DO NOTHING")
          .run(scope);
        let newTokens = 0;
        const insert = this.#db.prepare(
          "INSERT INTO nb_tokens (scope, token) VALUES (?, ?) ON CONFLICT(scope, token) DO NOTHING",
        );
        const update = this.#db.prepare(
          `UPDATE nb_tokens SET ${column} = MAX(0, ${column} + ?) WHERE scope = ? AND token = ?`,
        );
        for (const token of unique) {
          if (delta > 0) newTokens += Number(insert.run(scope, token).changes);
          update.run(delta, scope, token);
        }
        this.#db
          .prepare(
            `UPDATE nb_totals SET
               ${column}_docs = MAX(0, ${column}_docs + :delta),
               ${column}_tokens = MAX(0, ${column}_tokens + :tokens),
               vocab = vocab + :newTokens
             WHERE scope = :scope`,
          )
          .run({ delta, tokens: delta * unique.length, newTokens, scope });
      }
    });
  }
}
