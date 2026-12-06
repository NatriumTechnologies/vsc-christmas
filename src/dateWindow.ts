/**
 * Pure local-calendar date math for the seasonal icon window:
 * inclusive [day after US Thanksgiving, December 25].
 */

export function normalizeLocalDate(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function formatIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseIsoDate(iso: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) {
    throw new Error(`Invalid ISO date (expected YYYY-MM-DD): ${iso}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(year, month - 1, day);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    throw new Error(`Calendar date does not exist: ${iso}`);
  }
  return parsed;
}

/**
 * Returns US Thanksgiving (4th Thursday of November) in local time.
 */
export function thanksgivingDate(year: number): Date {
  const nov1 = new Date(year, 10, 1); // Month 10 = November
  const daysUntilThursday = (4 - nov1.getDay() + 7) % 7;
  const firstThursday = 1 + daysUntilThursday;
  return new Date(year, 10, firstThursday + 21);
}

export function seasonWindow(year: number): { start: Date; end: Date } {
  const tg = thanksgivingDate(year);
  const start = new Date(tg.getFullYear(), tg.getMonth(), tg.getDate() + 1);
  const end = new Date(year, 11, 25); // Month 11 = December
  return { start, end };
}

export function isInSeason(checkDate: Date = new Date()): boolean {
  const target = normalizeLocalDate(checkDate);
  const { start, end } = seasonWindow(target.getFullYear());
  return target.getTime() >= start.getTime() && target.getTime() <= end.getTime();
}

export function msUntilNextMidnight(now: Date = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5, 0);
  return Math.max(1000, next.getTime() - now.getTime());
}
