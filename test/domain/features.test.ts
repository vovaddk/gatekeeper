import { describe, expect, it } from "vitest";
import {
  type MessageInput,
  extractFeatures,
  registrableDomain,
} from "../../src/domain/features.ts";

const base: MessageInput = {
  text: "",
  entities: [],
  isChannelForward: false,
  isForward: false,
  hasInlineKeyboard: false,
  media: "none",
  tenure: { hoursInChat: null, messageCount: 50, verified: true, trusted: false },
};

const features = (patch: Partial<MessageInput>) => extractFeatures({ ...base, ...patch });

describe("feature extraction", () => {
  it("finds links with and without a scheme, but not file names", () => {
    const f = features({
      text: "see https://docs.docker.com/x and bit.ly/abc, built with node.js",
    });
    expect(f.domains).toEqual(["docker.com", "bit.ly"]);
    expect(f.shortenerLinks).toBe(1);
    expect(f.tokens).toEqual(
      expect.arrayContaining(["#link", "#dom:docker.com", "#dom:bit.ly", "#shortener"]),
    );
  });

  it("sees through spaced-out t.me links and counts invite links", () => {
    const f = features({ text: "join t . me/+AbCdEf123" });
    expect(f.inviteLinks).toBe(1);
    expect(f.tokens).toContain("#invite");
  });

  it("detects links hidden behind other text", () => {
    const f = features({
      text: "Claim your prize here",
      entities: [{ type: "text_link", offset: 16, length: 4, url: "https://airdrop-claim.site/x" }],
    });
    expect(f.hiddenLinks).toBe(1);
    expect(f.domains).toEqual(["airdrop-claim.site"]);
    expect(f.tokens).toContain("#hidden-link");
  });

  it("counts @mentions and text mentions", () => {
    const f = features({
      text: "@anna_dev @olena_k @maksym_ua hi, mail me at me@example.com",
      entities: [{ type: "text_mention", offset: 0, length: 3 }],
    });
    expect(f.mentions).toBe(4);
    expect(f.tokens).toContain("#mentions:many");
  });

  it("adds tenure, forward, media and style tokens", () => {
    const f = features({
      text: "BUY NOW CHEAP ACCOUNTS 🔥🔥🔥",
      isChannelForward: true,
      isForward: true,
      media: "photo",
      tenure: { hoursInChat: 0.2, messageCount: 0, verified: false, trusted: false },
    });
    expect(f.tokens).toEqual(
      expect.arrayContaining([
        "#fwd:channel",
        "#media:photo",
        "#caps",
        "#age:<1h",
        "#msgs:first",
        "#unverified",
      ]),
    );
  });

  it("adds word bigrams and money/phone markers", () => {
    const f = features({ text: "earn money from 500$ call +380 67 123 45 67" });
    expect(f.tokens).toContain("earn_money");
    expect(f.hasMoney).toBe(true);
    expect(f.hasPhone).toBe(true);
  });

  it("reduces hosts to registrable domains", () => {
    expect(registrableDomain("https://www.sub.example.com/a")).toBe("example.com");
    expect(registrableDomain("news.bbc.co.uk")).toBe("bbc.co.uk");
    expect(registrableDomain("not a url")).toBeNull();
  });
});
