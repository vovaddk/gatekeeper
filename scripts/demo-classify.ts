/**
 * Classify a message with a model trained on the synthetic dataset, no Telegram needed:
 *
 *   npm run demo:classify "Кому цікавий заробіток? Пишіть + в лс"
 *   npm run demo:classify -- --newcomer "my blog https://bit.ly/abc"
 */
import { NaiveBayesModel, classify } from "../src/domain/bayes.ts";
import { combineConfidence, decideAction } from "../src/domain/decision.ts";
import { type Tenure, extractFeatures } from "../src/domain/features.ts";
import { evaluateRules } from "../src/domain/rules.ts";
import { DEFAULT_SETTINGS } from "../src/domain/settings.ts";
import { generateDataset } from "../src/eval/dataset.ts";

const args = process.argv.slice(2);
const newcomer = args.includes("--newcomer");
const text = args
  .filter((a) => a !== "--newcomer")
  .join(" ")
  .trim();
if (!text) {
  console.error('Usage: npm run demo:classify -- [--newcomer] "message text"');
  process.exit(1);
}

const model = new NaiveBayesModel();
for (const m of generateDataset()) {
  if (m.chat === "general") model.train(extractFeatures(m.input).tokens, m.label);
}

const tenure: Tenure = newcomer
  ? { hoursInChat: 0.2, messageCount: 0, verified: true, trusted: false }
  : { hoursInChat: null, messageCount: 120, verified: true, trusted: false };
const features = extractFeatures({
  text,
  entities: [],
  isChannelForward: false,
  isForward: false,
  hasInlineKeyboard: false,
  media: "none",
  tenure,
});
const result = classify(features.tokens, [model.layer(features.tokens)]);
const hits = evaluateRules({
  features,
  tenure,
  settings: DEFAULT_SETTINGS,
  recentMessages: 1,
  duplicateChats: 1,
});
const confidence = combineConfidence(result?.pSpam ?? null, hits);

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
console.log(`Message:     ${text}`);
console.log(`Sender:      ${newcomer ? "newcomer (joined 12 min ago)" : "established member"}`);
console.log(`Words:       ${features.words.join(" ")}`);
console.log(`Classifier:  ${result ? pct(result.pSpam) : "not ready"}`);
for (const c of result?.contributions.slice(0, 8) ?? []) {
  console.log(`  ${c.weight > 0 ? "+" : "-"} ${Math.abs(c.weight).toFixed(2)}  ${c.token}`);
}
console.log(`Rules:       ${hits.map((h) => `${h.rule} (${h.severity})`).join(", ") || "none"}`);
console.log(
  `Confidence:  ${pct(confidence)} → ${decideAction(confidence, DEFAULT_SETTINGS.thresholds, hits)}`,
);
