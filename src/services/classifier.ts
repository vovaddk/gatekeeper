import {
  type Classification,
  DEFAULT_CLASSIFIER_OPTIONS,
  type Label,
  type Totals,
  classify,
} from "../domain/bayes.ts";
import type { ChatSettings } from "../domain/settings.ts";
import { GLOBAL_SCOPE } from "../db/model-store.ts";
import type { CoreDeps } from "./deps.ts";

/**
 * The spam model as the rest of the app sees it: per-chat counts layered over the global model,
 * trained only by admin verdicts (and, optionally, sampled messages of established members).
 */
export class ClassifierService {
  readonly #deps: CoreDeps;

  constructor(deps: CoreDeps) {
    this.#deps = deps;
  }

  classify(
    chatId: number,
    features: readonly string[],
    settings: ChatSettings,
  ): Classification | null {
    if (!settings.classifier.enabled) return null;
    const { repos, config } = this.#deps;
    const layers = settings.classifier.useGlobalModel
      ? [
          repos.model.layer(GLOBAL_SCOPE, features, 1),
          repos.model.layer(chatId, features, config.classifier.chatWeight),
        ]
      : [repos.model.layer(chatId, features, 1)];
    return classify(features, layers, {
      ...DEFAULT_CLASSIFIER_OPTIONS,
      minDocs: config.classifier.minDocs,
    });
  }

  /**
   * Trains one document into the chat's model and the global one. When an admin flips an earlier
   * verdict, the old label is removed first, so a mistake doesn't stay in the counts forever.
   */
  learn(chatId: number, features: readonly string[], label: Label, previous: Label | null): void {
    if (previous === label) return;
    const scopes = [chatId, GLOBAL_SCOPE];
    if (previous) this.#deps.repos.model.train(scopes, features, previous, -1);
    this.#deps.repos.model.train(scopes, features, label, 1);
  }

  /** Learns "not spam" into the chat's own model only (high-volume, chat-specific). */
  learnHamLocally(chatId: number, features: readonly string[]): void {
    this.#deps.repos.model.train([chatId], features, "ham", 1);
  }

  totals(chatId: number): { chat: Totals; global: Totals } {
    return {
      chat: this.#deps.repos.model.totals(chatId),
      global: this.#deps.repos.model.totals(GLOBAL_SCOPE),
    };
  }
}
