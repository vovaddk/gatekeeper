import { writeFileSync } from "node:fs";
import { formatReport, runEvaluation } from "../src/eval/evaluate.ts";

const started = performance.now();
const markdown = formatReport(runEvaluation());
const out = new URL("../docs/classifier-eval.md", import.meta.url);
writeFileSync(out, `# Classifier evaluation\n\n${markdown}\n`);
console.log(markdown);
console.log(
  `\n(${Math.round(performance.now() - started)} ms, written to docs/classifier-eval.md)`,
);
