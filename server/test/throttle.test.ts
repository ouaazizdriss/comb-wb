import { describe, it, expect, beforeEach } from 'vitest';
import { assertNotThrottled, recordFailure, recordSuccess, resetThrottle } from '../src/security/throttle.ts';

describe('per-account attempt throttle', () => {
  beforeEach(() => resetThrottle());
  it('allows a few failures, then holds the account', () => {
    for (let i = 0; i < 4; i++) recordFailure('login:a@x.test');
    expect(() => assertNotThrottled('login:a@x.test')).not.toThrow();
    recordFailure('login:a@x.test');
    expect(() => assertNotThrottled('login:a@x.test')).toThrow(/Too many failed attempts/);
  });
  it('is per account', () => {
    for (let i = 0; i < 6; i++) recordFailure('login:a@x.test');
    expect(() => assertNotThrottled('login:b@x.test')).not.toThrow();
  });
  it('a success clears the count', () => {
    for (let i = 0; i < 4; i++) recordFailure('mfa:1');
    recordSuccess('mfa:1');
    recordFailure('mfa:1');
    expect(() => assertNotThrottled('mfa:1')).not.toThrow();
  });
});
