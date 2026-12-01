/**
 * When a test books a run "a little before now" to count in this month's spending, near a
 * month's start that instant is last month: the server's ledger counts months by its own clock
 * (the machine's local time) and the run would not count. This places the run `ago` before `now`,
 * but never before the start of `now`'s local month, and never ending after `now`, so it counts
 * in this month whatever the time of day the suite runs at.
 */
export function runThisMonth(
  now: number,
  ago: number,
  length: number,
): { startedAt: number; endedAt: number } {
  const at = new Date(now);
  const monthStart = new Date(at.getFullYear(), at.getMonth(), 1).getTime();
  const startedAt = Math.max(now - ago, monthStart);
  return { startedAt, endedAt: Math.min(startedAt + length, now) };
}
