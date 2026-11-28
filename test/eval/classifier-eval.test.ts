import { describe, expect, it } from "vitest";
import { campaignSplit, generateDataset } from "../../src/eval/dataset.ts";
import { metrics, runEvaluation } from "../../src/eval/evaluate.ts";

/**
 * The README's evaluation numbers come from `runEvaluation()`. These tests pin them to floors, so
 * a change to the tokeniser, features or classifier that makes things worse fails CI.
 */
describe("classifier evaluation on the synthetic dataset", () => {
  const report = runEvaluation();

  it("generalises to spam campaigns it never saw", () => {
    const nb = report.unseenCampaigns.naiveBayes;
    expect(nb.precision).toBeGreaterThanOrEqual(0.88);
    expect(nb.recall).toBeGreaterThanOrEqual(0.92);
  });

  it("the combined pipeline at the delete threshold is precise", () => {
    const del = report.unseenCampaigns.combinedDelete;
    expect(del.precision).toBeGreaterThanOrEqual(0.95);
    expect(del.recall).toBeGreaterThanOrEqual(0.88);
    expect(del.fpr).toBeLessThanOrEqual(0.025);
  });

  it("rules alone are precise but miss link-less spam (why the classifier exists)", () => {
    const rules = report.unseenCampaigns.rulesOnly;
    expect(rules.precision).toBeGreaterThanOrEqual(0.85);
    expect(rules.recall).toBeLessThan(report.unseenCampaigns.naiveBayes.recall);
  });

  it("works in all three languages", () => {
    for (const lang of ["en", "uk", "ru"] as const) {
      expect(report.byLanguage[lang].recall).toBeGreaterThanOrEqual(0.9);
      expect(report.byLanguage[lang].precision).toBeGreaterThanOrEqual(0.8);
    }
  });

  it("gets better with more verdicts", () => {
    const curve = report.learningCurve.filter((p) => p.metrics !== null).map((p) => p.metrics!.f1);
    expect(curve.length).toBeGreaterThanOrEqual(5);
    expect(curve.at(-1)!).toBeGreaterThan(curve[0]!);
  });

  it("a chat's own verdicts cut false positives in a chat whose normal talk looks like spam", () => {
    expect(report.perChat.globalOnly.fpr).toBeGreaterThan(0.05);
    expect(report.perChat.globalPlusChat.fpr).toBeLessThan(report.perChat.globalOnly.fpr / 3);
    expect(report.perChat.globalPlusChat.recall).toBeGreaterThanOrEqual(0.95);
  });

  it("is deterministic", () => {
    expect(runEvaluation({ seeds: [1], folds: 5 }).unseenCampaigns).toEqual(report.unseenCampaigns);
  });

  it("campaign split keeps every campaign on one side", () => {
    const data = generateDataset().filter((m) => m.chat === "general");
    const { train, test } = campaignSplit(data, 0, 5);
    const trainCampaigns = new Set(train.map((m) => m.campaign));
    expect(test.some((m) => trainCampaigns.has(m.campaign))).toBe(false);
    expect(train.length + test.length).toBe(data.length);
  });

  it("computes precision and recall correctly", () => {
    const m = metrics([
      { actual: "spam", predicted: "spam" },
      { actual: "spam", predicted: "ham" },
      { actual: "ham", predicted: "spam" },
      { actual: "ham", predicted: "ham" },
      { actual: "ham", predicted: "ham" },
    ]);
    expect(m).toMatchObject({ tp: 1, fn: 1, fp: 1, tn: 2, precision: 0.5, recall: 0.5 });
    expect(m.fpr).toBeCloseTo(1 / 3);
  });
});
