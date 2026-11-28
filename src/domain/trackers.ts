/**
 * In-memory sliding-window trackers for the flood and cross-chat duplicate rules. They are per
 * process by design: they only need the last few seconds or minutes, and losing them on restart
 * costs nothing. Both are bounded so thousands of busy groups cannot grow them without limit.
 */

export class FloodTracker {
  readonly #hits = new Map<string, number[]>();
  readonly #maxKeys: number;

  constructor(maxKeys = 50_000) {
    this.#maxKeys = maxKeys;
  }

  /** Records a message and returns how many the key sent within `windowMs`, this one included. */
  hit(key: string, now: number, windowMs: number): number {
    const since = now - windowMs;
    const times = (this.#hits.get(key) ?? []).filter((t) => t > since);
    times.push(now);
    this.#hits.delete(key); // re-insert so Map order ≈ least recently used first
    this.#hits.set(key, times);
    if (this.#hits.size > this.#maxKeys) {
      const oldest = this.#hits.keys().next().value;
      if (oldest !== undefined) this.#hits.delete(oldest);
    }
    return times.length;
  }

  get size(): number {
    return this.#hits.size;
  }
}

export class DuplicateTracker {
  readonly #seen = new Map<string, Map<number, number>>(); // fingerprint → chat → last seen
  readonly #maxKeys: number;

  constructor(maxKeys = 20_000) {
    this.#maxKeys = maxKeys;
  }

  /** Records a fingerprint in a chat; returns the number of distinct chats within `windowMs`. */
  record(fingerprint: string, chatId: number, now: number, windowMs: number): number {
    const chats = this.#seen.get(fingerprint) ?? new Map<number, number>();
    for (const [chat, at] of chats) if (at <= now - windowMs) chats.delete(chat);
    chats.set(chatId, now);
    this.#seen.delete(fingerprint);
    this.#seen.set(fingerprint, chats);
    if (this.#seen.size > this.#maxKeys) {
      const oldest = this.#seen.keys().next().value;
      if (oldest !== undefined) this.#seen.delete(oldest);
    }
    return chats.size;
  }
}
