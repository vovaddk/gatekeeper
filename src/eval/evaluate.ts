import {
  type ClassifierOptions,
  DEFAULT_CLASSIFIER_OPTIONS,
  type Label,
  type ModelLayer,
  NaiveBayesModel,
  classify,
} from "../domain/bayes.ts";
import { combineConfidence } from "../domain/decision.ts";
import { extractFeatures, type MessageFeatures } from "../domain/features.ts";
import { seededRng } from "../domain/random.ts";
import { evaluateRules } from "../domain/rules.ts";
import { DEFAULT_SETTINGS } from "../domain/settings.ts";
import {
  DEFAULT_DATASET,
  type LabelledMessage,
  type Lang,
  campaignSplit,
  generateDataset,
  stratifiedSplit,
} from "./dataset.ts";

export interface Metrics {
  readonly tp: number;
  readonly fp: number;
  readonly tn: number;
  readonly fn: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  /** False-positive rate: share of legitimate messages flagged. */
  readonly fpr: number;
  readonly accuracy: number;
}

export function metrics(pairs: readonly { actual: Label; predicted: Label }[]): Metrics {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (const { actual, predicted } of pairs) {
    if (predicted === "spam") {
      if (actual === "spam") tp++;
      else fp++;
    } else if (actual === "ham") tn++;
    else fn++;
  }
  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    tp,
    fp,
    tn,
    fn,
    precision,
    recall,
    f1,
    fpr: fp + tn === 0 ? 0 : fp / (fp + tn),
    accuracy: (tp + tn) / Math.max(1, pairs.length),
  };
}

export function averageMetrics(list: readonly Metrics[]): Metrics {
  const avg = (key: keyof Metrics) => list.reduce((sum, m) => sum + m[key], 0) / list.length;
  return {
    tp: avg("tp"),
    fp: avg("fp"),
    tn: avg("tn"),
    fn: avg("fn"),
    precision: avg("precision"),
    recall: avg("recall"),
    f1: avg("f1"),
    fpr: avg("fpr"),
    accuracy: avg("accuracy"),
  };
}

interface Prepared {
  readonly message: LabelledMessage;
  readonly features: MessageFeatures;
}

function prepare(messages: readonly LabelledMessage[]): Prepared[] {
  return messages.map((message) => ({ message, features: extractFeatures(message.input) }));
}

function train(items: readonly Prepared[]): NaiveBayesModel {
  const model = new NaiveBayesModel();
  for (const item of items) model.train(item.features.tokens, item.message.label);
  return model;
}

interface Scored {
  readonly actual: Label;
  readonly lang: Lang;
  readonly pSpam: number | null;
  readonly rulesOnly: number;
  readonly combined: number;
}

function score(
  items: readonly Prepared[],
  layersFor: (tokens: readonly string[]) => ModelLayer[],
  options: ClassifierOptions,
): Scored[] {
  return items.map(({ message, features }) => {
    const result = classify(features.tokens, layersFor(features.tokens), options);
    const hits = evaluateRules({
      features,
      tenure: message.input.tenure,
      settings: DEFAULT_SETTINGS,
      recentMessages: 1,
      duplicateChats: 1,
    });
    const pSpam = result?.pSpam ?? null;
    return {
      actual: message.label,
      lang: message.lang,
      pSpam,
      rulesOnly: combineConfidence(null, hits),
      combined: combineConfidence(pSpam, hits),
    };
  });
}

function at(scored: readonly Scored[], pick: (s: Scored) => number | null, threshold: number) {
  return metrics(
    scored.map((s) => ({
      actual: s.actual,
      predicted: (pick(s) ?? 0) >= threshold ? "spam" : "ham",
    })),
  );
}

export interface ExperimentMetrics {
  readonly naiveBayes: Metrics;
  readonly rulesOnly: Metrics;
  readonly combinedReport: Metrics;
  readonly combinedDelete: Metrics;
}

export interface EvaluationReport {
  readonly dataset: { total: number; spam: number; ham: number; folds: number; seeds: number };
  /** General chat, test campaigns never seen in training (group k-fold by campaign). */
  readonly unseenCampaigns: ExperimentMetrics;
  /** General chat, random stratified 70/30 split: test campaigns were seen in training. */
  readonly knownCampaigns: ExperimentMetrics;
  readonly byLanguage: Readonly<Record<Lang, Metrics>>;
  readonly learningCurve: readonly { trainSize: number; metrics: Metrics | null }[];
  readonly perChat: {
    readonly globalOnly: Metrics;
    readonly globalPlusChat: Metrics;
    readonly chatOnly: Metrics;
  };
}

export interface EvaluationOptions {
  readonly folds?: number;
  readonly seeds?: readonly number[];
  readonly classifier?: ClassifierOptions;
  /** Weight of the per-chat layer when mixed with the global model. */
  readonly chatWeight?: number;
}

class Collector {
  readonly nb: Metrics[] = [];
  readonly rules: Metrics[] = [];
  readonly report: Metrics[] = [];
  readonly del: Metrics[] = [];

  add(scored: readonly Scored[]): void {
    this.nb.push(at(scored, (s) => s.pSpam, 0.5));
    this.rules.push(at(scored, (s) => s.rulesOnly, DEFAULT_SETTINGS.thresholds.report ?? 0.5));
    this.report.push(at(scored, (s) => s.combined, DEFAULT_SETTINGS.thresholds.report ?? 0.5));
    this.del.push(at(scored, (s) => s.combined, DEFAULT_SETTINGS.thresholds.delete ?? 0.8));
  }

  result(): ExperimentMetrics {
    return {
      naiveBayes: averageMetrics(this.nb),
      rulesOnly: averageMetrics(this.rules),
      combinedReport: averageMetrics(this.report),
      combinedDelete: averageMetrics(this.del),
    };
  }
}

function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  return items
    .map((item) => ({ item, key: rng() }))
    .sort((a, b) => a.key - b.key)
    .map((x) => x.item);
}

/** Runs every experiment from the README on the synthetic dataset. Deterministic. */
export function runEvaluation(options: EvaluationOptions = {}): EvaluationReport {
  const folds = options.folds ?? 5;
  const seeds = options.seeds ?? [1, 2, 3, 4, 5];
  const classifierOptions = options.classifier ?? DEFAULT_CLASSIFIER_OPTIONS;
  const chatWeight = options.chatWeight ?? 3;

  const dataset = generateDataset(DEFAULT_DATASET);
  const general = prepare(dataset.filter((m) => m.chat === "general")).map((p) => ({
    ...p,
    label: p.message.label,
    campaign: p.message.campaign,
  }));
  const crypto = prepare(dataset.filter((m) => m.chat === "crypto")).map((p) => ({
    ...p,
    label: p.message.label,
  }));

  // 1. Unseen campaigns: the honest number for "a new spam wave written in new words".
  const unseen = new Collector();
  const langs: Record<Lang, Metrics[]> = { en: [], uk: [], ru: [] };
  const curveSizes = [30, 60, 120, 250, 500, 1000];
  const curve = new Map<number, Metrics[]>();
  for (let fold = 0; fold < folds; fold++) {
    const split = campaignSplit(general, fold, folds);
    const model = train(split.train);
    const scored = score(split.test, (t) => [model.layer(t)], classifierOptions);
    unseen.add(scored);
    for (const lang of ["en", "uk", "ru"] as const) {
      langs[lang].push(
        at(
          scored.filter((s) => s.lang === lang),
          (s) => s.combined,
          0.5,
        ),
      );
    }
    // Learning curve: how many admin verdicts the classifier needs.
    const order = shuffled(split.train, seededRng(fold + 100));
    for (const size of curveSizes) {
      const subset = train(order.slice(0, size));
      const s = score(split.test, (t) => [subset.layer(t)], classifierOptions);
      if (s.every((x) => x.pSpam !== null)) {
        const list = curve.get(size) ?? [];
        list.push(at(s, (x) => x.pSpam, 0.5));
        curve.set(size, list);
      }
    }
  }

  // 2. Known campaigns, and 3. the per-chat model, over random splits.
  const known = new Collector();
  const perChat = {
    globalOnly: [] as Metrics[],
    globalPlusChat: [] as Metrics[],
    chatOnly: [] as Metrics[],
  };
  for (const seed of seeds) {
    const rng = seededRng(seed);
    const split = stratifiedSplit(general, 0.3, rng);
    const model = train(split.train);
    known.add(score(split.test, (t) => [model.layer(t)], classifierOptions));

    const cryptoSplit = stratifiedSplit(crypto, 0.5, rng);
    const chatModel = train(cryptoSplit.train);
    const nbOnly = (layers: (t: readonly string[]) => ModelLayer[]) =>
      at(score(cryptoSplit.test, layers, classifierOptions), (s) => s.pSpam, 0.5);
    perChat.globalOnly.push(nbOnly((t) => [model.layer(t)]));
    perChat.globalPlusChat.push(nbOnly((t) => [model.layer(t), chatModel.layer(t, chatWeight)]));
    perChat.chatOnly.push(nbOnly((t) => [chatModel.layer(t)]));
  }

  const spam = dataset.filter((m) => m.label === "spam").length;
  return {
    dataset: {
      total: dataset.length,
      spam,
      ham: dataset.length - spam,
      folds,
      seeds: seeds.length,
    },
    unseenCampaigns: unseen.result(),
    knownCampaigns: known.result(),
    byLanguage: {
      en: averageMetrics(langs.en),
      uk: averageMetrics(langs.uk),
      ru: averageMetrics(langs.ru),
    },
    learningCurve: curveSizes.map((trainSize) => {
      const list = curve.get(trainSize);
      return { trainSize, metrics: list && list.length === folds ? averageMetrics(list) : null };
    }),
    perChat: {
      globalOnly: averageMetrics(perChat.globalOnly),
      globalPlusChat: averageMetrics(perChat.globalPlusChat),
      chatOnly: averageMetrics(perChat.chatOnly),
    },
  };
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

function row(name: string, m: Metrics): string {
  return `| ${name} | ${pct(m.precision)} | ${pct(m.recall)} | ${pct(m.f1)} | ${pct(m.fpr)} |`;
}

function experimentRows(m: ExperimentMetrics): string[] {
  return [
    row("Naive Bayes alone (p ≥ 0.5)", m.naiveBayes),
    row("Rules alone (confidence ≥ 0.5)", m.rulesOnly),
    row("Combined → report (≥ 0.5)", m.combinedReport),
    row("Combined → delete (≥ 0.8)", m.combinedDelete),
  ];
}

/** Markdown used for `docs/classifier-eval.md` and the README. */
export function formatReport(r: EvaluationReport): string {
  const head =
    "| | Precision | Recall | F1 | False-positive rate |\n| --- | ---: | ---: | ---: | ---: |";
  return [
    `Synthetic dataset: ${r.dataset.total} messages (${r.dataset.spam} spam, ${r.dataset.ham} ham) ` +
      "in Ukrainian, Russian and English. Reproduce with `npm run eval`.",
    "",
    `**Unseen campaigns** (general chat; ${r.dataset.folds}-fold split by campaign, so every test ` +
      "message comes from a template the model never saw, in any language):",
    "",
    head,
    ...experimentRows(r.unseenCampaigns),
    "",
    `**Known campaigns** (general chat; random stratified 70/30 split, ${r.dataset.seeds} seeds):`,
    "",
    head,
    ...experimentRows(r.knownCampaigns),
    "",
    "**By language** (unseen campaigns, combined ≥ 0.5):",
    "",
    head,
    row("English", r.byLanguage.en),
    row("Ukrainian", r.byLanguage.uk),
    row("Russian", r.byLanguage.ru),
    "",
    "**Learning curve** (unseen campaigns, naive Bayes alone, by number of training verdicts):",
    "",
    "| Training messages | Precision | Recall | F1 |\n| ---: | ---: | ---: | ---: |",
    ...r.learningCurve.map(({ trainSize, metrics: m }) =>
      m
        ? `| ${trainSize} | ${pct(m.precision)} | ${pct(m.recall)} | ${pct(m.f1)} |`
        : `| ${trainSize} | not ready (< ${DEFAULT_CLASSIFIER_OPTIONS.minDocs} per class) | | |`,
    ),
    "",
    "**Per-chat model** (crypto traders' chat, naive Bayes alone, 50/50 split of that chat):",
    "",
    head,
    row("Global model only", r.perChat.globalOnly),
    row("Global + this chat's verdicts (×3)", r.perChat.globalPlusChat),
    row("This chat's verdicts only", r.perChat.chatOnly),
  ].join("\n");
}
