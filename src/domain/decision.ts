import type { RuleHit, Severity } from "./rules.ts";
import type { ChatSettings } from "./settings.ts";

export type Action = "none" | "report" | "delete" | "mute" | "ban";

/** Ordered from mildest to harshest; each action includes the ones before it (ban also deletes). */
export const ACTIONS: readonly Action[] = ["none", "report", "delete", "mute", "ban"];

export const SEVERITY_WEIGHT: Readonly<Record<Severity, number>> = {
  low: 0.25,
  medium: 0.5,
  high: 0.85,
};

/**
 * The classifier's own evidence is capped: naive Bayes is famously overconfident, and words alone
 * should never get a member banned. With the default thresholds the classifier can at most mute;
 * a ban also needs a high-severity rule (a hidden link from a newcomer, an invite link, …).
 */
export const CLASSIFIER_CAP = 0.95;

/**
 * Combines the classifier and the rules with a noisy-OR: each source is treated as independent
 * evidence that the message is spam, so `1 − Π(1 − pᵢ)`. Rules can only raise the score: they
 * encode admin policy ("no links from newcomers") that should apply however innocent the words look.
 */
export function combineConfidence(pSpam: number | null, hits: readonly RuleHit[]): number {
  let notSpam = pSpam === null ? 1 : 1 - Math.min(pSpam, CLASSIFIER_CAP);
  for (const hit of hits) notSpam *= 1 - SEVERITY_WEIGHT[hit.severity];
  return 1 - notSpam;
}

function rank(action: Action): number {
  return ACTIONS.indexOf(action);
}

export function harsher(a: Action, b: Action): Action {
  return rank(a) >= rank(b) ? a : b;
}

/** The harshest enabled action whose threshold the confidence reaches, raised by forced actions. */
export function decideAction(
  confidence: number,
  thresholds: ChatSettings["thresholds"],
  hits: readonly RuleHit[] = [],
): Action {
  let action: Action = "none";
  for (const candidate of ["report", "delete", "mute", "ban"] as const) {
    const limit = thresholds[candidate];
    if (limit !== null && confidence >= limit) action = candidate;
  }
  for (const hit of hits) if (hit.forceAction) action = harsher(action, hit.forceAction);
  return action;
}

export function includesDelete(action: Action): boolean {
  return rank(action) >= rank("delete");
}
