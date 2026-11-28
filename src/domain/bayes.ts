/**
 * Binarised multinomial naive Bayes, written from scratch.
 *
 * Each message is a *set* of features (a word counts once per message, which works better than
 * raw counts on short chat texts). For a message with features t₁…tₙ:
 *
 *   log-odds = log P(spam)/P(ham) + Σᵢ log P(tᵢ|spam)/P(tᵢ|ham)
 *   P(t|c)   = (n(t,c) + α) / (N(c) + α·|V|)          Laplace / Lidstone smoothing
 *   P(spam|message) = σ(log-odds / T)                  T = temperature (calibration)
 *
 * Models are layered: a chat's own counts are mixed with the global model's counts, the chat
 * weighted `w` times (`n(t,c) = w·n_chat + n_global`). With little local data the global model
 * dominates; as admins of that chat give verdicts, its own vocabulary takes over. This is
 * back-off smoothing of the per-chat estimates towards a shared prior.
 */

export type Label = "spam" | "ham";

export interface Totals {
  readonly spamDocs: number;
  readonly hamDocs: number;
  readonly spamTokens: number;
  readonly hamTokens: number;
  /** Distinct tokens ever seen in this model. */
  readonly vocab: number;
}

export interface TokenCounts {
  readonly spam: number;
  readonly ham: number;
}

export const EMPTY_TOTALS: Totals = {
  spamDocs: 0,
  hamDocs: 0,
  spamTokens: 0,
  hamTokens: 0,
  vocab: 0,
};

/** A model snapshot restricted to the tokens of the message being classified. */
export interface ModelLayer {
  readonly totals: Totals;
  readonly counts: ReadonlyMap<string, TokenCounts>;
  /** Relative weight of this layer (the per-chat layer is usually weighted > 1). */
  readonly weight: number;
}

export interface ClassifierOptions {
  /** Smoothing constant α. */
  readonly alpha: number;
  /** Temperature T > 0 that softens NB's notorious overconfidence. */
  readonly temperature: number;
  /** Both classes need at least this many (weighted) training documents. */
  readonly minDocs: number;
}

export const DEFAULT_CLASSIFIER_OPTIONS: ClassifierOptions = {
  alpha: 0.5,
  temperature: 3,
  minDocs: 10,
};

export interface Contribution {
  readonly token: string;
  /** log P(t|spam) − log P(t|ham), divided by the temperature. Positive = spammy. */
  readonly weight: number;
}

export interface Classification {
  readonly pSpam: number;
  readonly logOdds: number;
  /** Features sorted by |weight|, strongest first. */
  readonly contributions: readonly Contribution[];
  readonly docs: { readonly spam: number; readonly ham: number };
}

/** Classifies a set of features; returns null while the model has too little training data. */
export function classify(
  features: readonly string[],
  layers: readonly ModelLayer[],
  options: ClassifierOptions = DEFAULT_CLASSIFIER_OPTIONS,
): Classification | null {
  let spamDocs = 0;
  let hamDocs = 0;
  let spamTokens = 0;
  let hamTokens = 0;
  let vocab = 0;
  for (const layer of layers) {
    spamDocs += layer.weight * layer.totals.spamDocs;
    hamDocs += layer.weight * layer.totals.hamDocs;
    spamTokens += layer.weight * layer.totals.spamTokens;
    hamTokens += layer.weight * layer.totals.hamTokens;
    vocab = Math.max(vocab, layer.totals.vocab);
  }
  if (spamDocs < options.minDocs || hamDocs < options.minDocs) return null;

  const { alpha, temperature } = options;
  const prior = Math.log((spamDocs + 1) / (hamDocs + 1));
  const spamDenominator = Math.log(spamTokens + alpha * vocab);
  const hamDenominator = Math.log(hamTokens + alpha * vocab);

  let logOdds = prior;
  const contributions: Contribution[] = [];
  for (const token of new Set(features)) {
    let spam = 0;
    let ham = 0;
    for (const layer of layers) {
      const counts = layer.counts.get(token);
      if (!counts) continue;
      spam += layer.weight * counts.spam;
      ham += layer.weight * counts.ham;
    }
    // A token no model has ever seen carries no evidence. (Scoring it anyway would push every
    // novel word towards the class with fewer tokens.)
    if (spam === 0 && ham === 0) continue;
    const weight =
      Math.log(spam + alpha) - spamDenominator - (Math.log(ham + alpha) - hamDenominator);
    logOdds += weight;
    contributions.push({ token, weight: weight / temperature });
  }
  contributions.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));
  const scaled = logOdds / temperature;
  return {
    pSpam: 1 / (1 + Math.exp(-scaled)),
    logOdds: scaled,
    contributions,
    docs: { spam: spamDocs, ham: hamDocs },
  };
}

/** An in-memory model: used by the evaluation, the tests and as the shape of the SQLite store. */
export class NaiveBayesModel {
  #totals = { ...EMPTY_TOTALS };
  readonly #counts = new Map<string, { spam: number; ham: number }>();

  get totals(): Totals {
    return { ...this.#totals };
  }

  /** Adds (`delta = 1`) or removes (`delta = -1`) one training document. */
  train(features: readonly string[], label: Label, delta: 1 | -1 = 1): void {
    const unique = [...new Set(features)];
    for (const token of unique) {
      let counts = this.#counts.get(token);
      if (!counts) {
        if (delta < 0) continue;
        counts = { spam: 0, ham: 0 };
        this.#counts.set(token, counts);
        this.#totals.vocab++;
      }
      counts[label] = Math.max(0, counts[label] + delta);
    }
    if (label === "spam") {
      this.#totals.spamDocs = Math.max(0, this.#totals.spamDocs + delta);
      this.#totals.spamTokens = Math.max(0, this.#totals.spamTokens + delta * unique.length);
    } else {
      this.#totals.hamDocs = Math.max(0, this.#totals.hamDocs + delta);
      this.#totals.hamTokens = Math.max(0, this.#totals.hamTokens + delta * unique.length);
    }
  }

  /** A layer containing only the requested tokens, like the SQLite store returns. */
  layer(features: readonly string[], weight = 1): ModelLayer {
    const counts = new Map<string, TokenCounts>();
    for (const token of features) {
      const c = this.#counts.get(token);
      if (c) counts.set(token, { spam: c.spam, ham: c.ham });
    }
    return { totals: this.totals, counts, weight };
  }

  countsOf(token: string): TokenCounts {
    const c = this.#counts.get(token);
    return c ? { spam: c.spam, ham: c.ham } : { spam: 0, ham: 0 };
  }
}
