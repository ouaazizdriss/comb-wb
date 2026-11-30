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
const MAX_KEYS = 100_000;

interface Entry { fails: number; until: number; last: number }
const entries = new Map<string, Entry>();
let saturatedUntil = 0;

/** Makes room for one more key. Returns false when every tracked account is in an active hold. */
function prune(now: number): boolean {
  if (entries.size < MAX_KEYS) return true;
  for (const [k, e] of entries) if (now - e.last > FORGET_MS && e.until < now) entries.delete(k);
  // Still full (a flood of distinct names): drop the oldest that are not being held. An active hold is
  // never dropped, or flooding the table with made-up names would release the account under attack.
  for (const [k, e] of entries) {
    if (entries.size < MAX_KEYS) break;
    if (e.until <= now) entries.delete(k);
  }
  return entries.size < MAX_KEYS;
}

/** Throws 429 while the account is held. Call before checking the secret. */
export function assertNotThrottled(key: string): void {
  const e = entries.get(key);
  const now = Date.now();
  const until = e ? e.until : saturatedUntil;
  if (until > now) {
    const secs = Math.ceil((until - now) / 1000);
    throw new HttpError(429, `Too many failed attempts. Try again in ${secs} seconds.`, { retryAfter: secs });
  }
}

export function recordFailure(key: string): void {
  const now = Date.now();
  const prev = entries.get(key);
  // The table is full of active holds, which takes an attack on a very large scale. A new name cannot be
  // tracked, so rather than let it be guessed without limit, untracked accounts are held for a short while.
  if (!prev && !prune(now)) { saturatedUntil = now + BASE_MS; return; }
  const fails = prev && now - prev.last < FORGET_MS ? prev.fails + 1 : 1;
  const over = fails - FREE;
  const until = over >= 0 ? now + Math.min(MAX_MS, BASE_MS * 2 ** Math.min(over, 10)) : 0;
  entries.set(key, { fails, until, last: now });
}

export function recordSuccess(key: string): void {
  entries.delete(key);
}

/** Test hook. */
export function resetThrottle(): void {
  entries.clear();
  saturatedUntil = 0;
}
