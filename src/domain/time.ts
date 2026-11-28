/** Offset of `timeZone` from UTC at `instant`, in ms (positive east of Greenwich). */
export function timeZoneOffset(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** Converts a wall-clock time in `timeZone` to an instant (DST-safe for non-ambiguous times). */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = guess - timeZoneOffset(guess, timeZone);
  return guess - timeZoneOffset(first, timeZone);
}

/**
 * The next `weekday` (0 = Sunday, 1 = Monday, …) at `hour`:00 local time, strictly after `now`.
 * Used to schedule the weekly stats report.
 */
export function nextWeeklySlot(
  now: number,
  timeZone: string,
  weekday: number,
  hour: number,
): number {
  const local = new Date(now + timeZoneOffset(now, timeZone));
  for (let addDays = 0; addDays <= 7; addDays++) {
    const d = new Date(
      Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + addDays),
    );
    if (d.getUTCDay() !== weekday) continue;
    const slot = zonedTimeToUtc(
      d.getUTCFullYear(),
      d.getUTCMonth() + 1,
      d.getUTCDate(),
      hour,
      0,
      timeZone,
    );
    if (slot > now) return slot;
  }
  throw new Error("unreachable: a weekday always occurs within 8 days");
}

export function utcDay(instant: number): string {
  return new Date(instant).toISOString().slice(0, 10);
}

export function assertTimeZone(timeZone: string): void {
  new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
}
