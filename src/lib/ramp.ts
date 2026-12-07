/**
 * The ramp for new mailboxes: 10 a day, 5 more each full week since it started, never above the mailbox's own limit.
 * Shared by the sender (through `$lib/server/accounts`) and the Mailboxes screen, so what the screen says is what is sent.
 */
export const RAMP_START = 10;
export const RAMP_STEP = 5;
const WEEK = 7 * 864e5;

type RampAccount = { dailyLimit: number; ramp?: { enabled: boolean; startedAt: Date | string } | null };

/** New mailboxes start at 10 a day and gain 5 a week until they reach their limit. */
export function effectiveDailyLimit(acc: RampAccount, now: Date): number {
  if (!acc.ramp?.enabled) return acc.dailyLimit;
  const weeks = Math.max(0, Math.floor((now.getTime() - new Date(acc.ramp.startedAt).getTime()) / WEEK));
  return Math.max(1, Math.min(acc.dailyLimit, RAMP_START + RAMP_STEP * weeks));
}

/** The first day the ramp that started at `startedAt` allows `n` a day. */
export function rampReaches(startedAt: Date | string, n: number): Date {
  const weeks = Math.max(0, Math.ceil((n - RAMP_START) / RAMP_STEP));
  return new Date(new Date(startedAt).getTime() + weeks * WEEK);
}
