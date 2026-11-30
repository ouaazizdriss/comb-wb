import { HttpError } from '../core/http.ts';

/*
 * Per-account attempt throttle for password and MFA checks. The route rate limit is per IP address,
 * which does nothing against guesses spread over many addresses; this one counts failures per account.
 * After FREE consecutive failures the account is held for a delay that doubles each time, up to MAX_MS.
 * Holds are short and temporary on purpose, so the limit cannot be used to shut someone out for long.
 * State is in memory: Comb runs as one process, and a restart only resets the counters.
 */
const FREE = 5;
const BASE_MS = 30_000;
const MAX_MS = 15 * 60_000;
const FORGET_MS = 60 * 60_000;
const MAX_UNKNOWN = 100_000;

interface Entry { fails: number; until: number; last: number }
/*
 * Two tables. Keys of accounts that exist are bounded by the number of users, so they are always
 * tracked and never dropped while held: a flood of made-up names cannot release an account under
 * attack. Keys of names that do not exist are tracked only so that the answer does not reveal which
 * accounts are real; that table is capped and drops its oldest entries, held or not, since there is no
 * secret behind them to guess. Neither case ever holds an account other than the one that failed.
 */
const known = new Map<string, Entry>();
const unknown = new Map<string, Entry>();

function sweep(table: Map<string, Entry>, now: number): void {
  for (const [k, e] of table) if (now - e.last > FORGET_MS && e.until < now) table.delete(k);
}
let lastSweep = 0;

/** Throws 429 while the account is held. Call before checking the secret. */
export function assertNotThrottled(key: string): void {
  const e = known.get(key) ?? unknown.get(key);
  const now = Date.now();
  if (e && e.until > now) {
    const secs = Math.ceil((e.until - now) / 1000);
    throw new HttpError(429, `Too many failed attempts. Try again in ${secs} seconds.`, { retryAfter: secs });
  }
}

/** `exists`: whether the key belongs to a real account (false for a sign-in name nobody has). */
export function recordFailure(key: string, exists = true): void {
  const now = Date.now();
  if (now - lastSweep > 60_000) { lastSweep = now; sweep(known, now); sweep(unknown, now); }
  const table = exists ? known : unknown;
  const prev = table.get(key);
  const fails = prev && now - prev.last < FORGET_MS ? prev.fails + 1 : 1;
  const over = fails - FREE;
  const until = over >= 0 ? now + Math.min(MAX_MS, BASE_MS * 2 ** Math.min(over, 10)) : 0;
  // Re-insert so the map stays ordered by last failure, oldest first.
  table.delete(key);
  table.set(key, { fails, until, last: now });
  if (!exists) for (const k of unknown.keys()) { if (unknown.size <= MAX_UNKNOWN) break; unknown.delete(k); }
}

export function recordSuccess(key: string): void {
  known.delete(key);
  unknown.delete(key);
}

/** Test hook. */
export function resetThrottle(): void {
  known.clear();
  unknown.clear();
  lastSweep = 0;
}
