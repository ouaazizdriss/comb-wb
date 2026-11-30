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
  it('a flood of other names does not release a held account', () => {
    for (let i = 0; i < 6; i++) recordFailure('login:victim@x.test');
    for (let i = 0; i < 100_050; i++) recordFailure('login:n' + i + '@x.test');
    expect(() => assertNotThrottled('login:victim@x.test')).toThrow(/Too many failed attempts/);
  });
  it('holds untracked accounts while the table is full of active holds', () => {
    for (let i = 0; i < 100_000; i++) for (let j = 0; j < 5; j++) recordFailure('login:n' + i + '@x.test');
    expect(() => assertNotThrottled('login:new@x.test')).not.toThrow();
    recordFailure('login:new@x.test');
    expect(() => assertNotThrottled('login:new@x.test')).toThrow(/Too many failed attempts/);
  });
});
