import { generateSecret, generateURI, verifySync } from 'otplib';
import { one, q } from '../db/meta.ts';
import { encryptSecret, decryptSecret } from './crypto.ts';

export function newMfaSecret(email: string): { secret: string; uri: string } {
  const secret = generateSecret();
  return { secret, uri: generateURI({ secret, label: email, issuer: 'Comb' }) };
}

export function checkTotp(secret: string, code: string): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  try {
    return verifySync({ secret, token: code, epochTolerance: 30 }).valid;
  } catch {
    return false;
  }
}

// Codes already accepted at sign-in, so one that was observed (shoulder, phishing proxy) cannot be used again
// while it is still inside its validity window. In memory: Comb runs as one process.
const usedCodes = new Map<string, number>();
const CODE_LIFETIME_MS = 120_000;

/** `once` (sign-in) refuses a code this user has already signed in with. */
export async function verifyUserTotp(userId: string, code: string, opts: { once?: boolean } = {}): Promise<boolean> {
  const row = await one('select mfa_secret_enc from users where id = $1 and mfa_enabled', [userId]);
  if (!row) return false;
  const secret = decryptSecret(row.mfa_secret_enc, 'user:' + userId + ':mfa');
  if (!secret || !checkTotp(secret, code)) return false;
  if (opts.once) {
    const now = Date.now();
    for (const [k, t] of usedCodes) if (t < now) usedCodes.delete(k);
    const key = userId + ':' + code;
    if (usedCodes.has(key)) return false;
    usedCodes.set(key, now + CODE_LIFETIME_MS);
  }
  return true;
}

export async function storeMfaSecret(userId: string, secret: string, enabled: boolean): Promise<void> {
  await q('update users set mfa_secret_enc = $2, mfa_enabled = $3 where id = $1', [
    userId, encryptSecret(secret, 'user:' + userId + ':mfa'), enabled,
  ]);
}
