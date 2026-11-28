import { describe, expect, it } from "vitest";
import { NaiveBayesModel, classify } from "../../src/domain/bayes.ts";
import { migrate, openDatabase } from "../../src/db/database.ts";
import { ModelStore } from "../../src/db/model-store.ts";

const options = { alpha: 0.5, temperature: 1, minDocs: 2 };

function trained(): NaiveBayesModel {
  const model = new NaiveBayesModel();
  model.train(["earn", "money", "#link"], "spam");
  model.train(["earn", "fast", "dm"], "spam");
  model.train(["casino", "bonus", "#link"], "spam");
  model.train(["docker", "nginx", "502"], "ham");
  model.train(["meetup", "thursday"], "ham");
  model.train(["thanks", "fixed"], "ham");
  return model;
}

describe("naive Bayes", () => {
  it("returns null until both classes have enough examples", () => {
    const model = new NaiveBayesModel();
    model.train(["earn"], "spam");
    model.train(["earn"], "spam");
    model.train(["hello"], "ham");
    expect(classify(["earn"], [model.layer(["earn"])], options)).toBeNull();
  });

  it("separates spam from ham and explains why", () => {
    const model = trained();
    const spam = classify(
      ["earn", "money", "dm"],
      [model.layer(["earn", "money", "dm"])],
      options,
    )!;
    const ham = classify(["docker", "nginx"], [model.layer(["docker", "nginx"])], options)!;
    expect(spam.pSpam).toBeGreaterThan(0.9);
    expect(ham.pSpam).toBeLessThan(0.1);
    expect(spam.contributions[0]!.token).toBe("earn");
    expect(spam.contributions.every((c) => c.weight > 0)).toBe(true);
  });

  it("ignores tokens no model has seen", () => {
    const model = trained();
    const a = classify(["earn"], [model.layer(["earn"])], options)!;
    const b = classify(["earn", "zzz", "qqq"], [model.layer(["earn", "zzz", "qqq"])], options)!;
    expect(b.pSpam).toBeCloseTo(a.pSpam, 10);
  });

  it("untraining exactly reverses training", () => {
    const model = trained();
    const before = model.totals;
    model.train(["earn", "new"], "ham");
    model.train(["earn", "new"], "ham", -1);
    expect(model.totals).toMatchObject({
      spamDocs: before.spamDocs,
      hamDocs: before.hamDocs,
      hamTokens: before.hamTokens,
    });
    expect(model.countsOf("earn")).toEqual({ spam: 2, ham: 0 });
  });

  it("temperature softens probabilities without changing the decision", () => {
    const model = trained();
    const tokens = ["earn", "money"];
    const sharp = classify(tokens, [model.layer(tokens)], { ...options, temperature: 1 })!;
    const soft = classify(tokens, [model.layer(tokens)], { ...options, temperature: 3 })!;
    expect(soft.pSpam).toBeLessThan(sharp.pSpam);
    expect(soft.pSpam).toBeGreaterThan(0.5);
  });

  it("a per-chat layer can overrule the global model for that chat's vocabulary", () => {
    const global = trained();
    for (let i = 0; i < 5; i++) global.train(["airdrop", "claim"], "spam");
    const chat = new NaiveBayesModel(); // a crypto chat where "airdrop" is everyday talk
    for (let i = 0; i < 6; i++) chat.train(["airdrop", "season", "over"], "ham");
    for (let i = 0; i < 2; i++) chat.train(["claim", "bonus", "#link"], "spam");
    const tokens = ["airdrop", "season"];
    const globalOnly = classify(tokens, [global.layer(tokens)], options)!;
    const layered = classify(tokens, [global.layer(tokens), chat.layer(tokens, 3)], options)!;
    expect(globalOnly.pSpam).toBeGreaterThan(0.5);
    expect(layered.pSpam).toBeLessThan(0.5);
  });

  it("the SQLite store gives exactly the same result as the in-memory model", () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const store = new ModelStore(db);
    const memory = new NaiveBayesModel();
    const docs: [string[], "spam" | "ham"][] = [
      [["earn", "money", "#link"], "spam"],
      [["earn", "fast"], "spam"],
      [["docker", "nginx"], "ham"],
      [["meetup", "docker"], "ham"],
    ];
    for (const [tokens, label] of docs) {
      memory.train(tokens, label);
      store.train([42], tokens, label, 1);
    }
    store.train([42], ["earn", "oops"], "ham", 1);
    store.train([42], ["earn", "oops"], "ham", -1);
    memory.train(["earn", "oops"], "ham");
    memory.train(["earn", "oops"], "ham", -1);

    const tokens = ["earn", "docker", "#link"];
    const a = classify(tokens, [memory.layer(tokens)], options)!;
    const b = classify(tokens, [store.layer(42, tokens, 1)], options)!;
    expect(b.pSpam).toBeCloseTo(a.pSpam, 12);
    expect(store.totals(42)).toMatchObject({ spamDocs: 2, hamDocs: 2 });
  });
});
