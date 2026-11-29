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
const MAX_KEYS = 20_000;

interface Entry { fails: number; until: number; last: number }
const entries = new Map<string, Entry>();

function prune(now: number): void {
  if (entries.size < MAX_KEYS) return;
  for (const [k, e] of entries) if (now - e.last > FORGET_MS && e.until < now) entries.delete(k);
  // Still full (a flood of distinct names): drop the oldest so memory stays bounded.
  for (const k of entries.keys()) {
    if (entries.size < MAX_KEYS) break;
    entries.delete(k);
  }
}

/** Throws 429 while the account is held. Call before checking the secret. */
export function assertNotThrottled(key: string): void {
  const e = entries.get(key);
  const now = Date.now();
  if (e && e.until > now) {
    const secs = Math.ceil((e.until - now) / 1000);
    throw new HttpError(429, `Too many failed attempts. Try again in ${secs} seconds.`, { retryAfter: secs });
  }
}

export function recordFailure(key: string): void {
  const now = Date.now();
  prune(now);
  const prev = entries.get(key);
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
}
