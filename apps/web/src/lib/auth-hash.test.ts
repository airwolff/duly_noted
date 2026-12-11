import { describe, it, expect } from 'vitest';
import { needsPassword, parseAuthHash } from './auth-hash.js';

describe('parseAuthHash', () => {
  it('reads the session from an invite link fragment', () => {
    expect(
      parseAuthHash(
        '#access_token=a.b.c&expires_in=3600&refresh_token=r1&token_type=bearer&type=invite',
      ),
    ).toEqual({ kind: 'session', accessToken: 'a.b.c', refreshToken: 'r1', type: 'invite' });
  });

  it('reads an expired-link error, preferring error_code', () => {
    expect(
      parseAuthHash(
        '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid',
      ),
    ).toEqual({ kind: 'error', code: 'otp_expired' });
    expect(parseAuthHash('#error=access_denied')).toEqual({ kind: 'error', code: 'access_denied' });
  });

  it('ignores ordinary fragments and half a session', () => {
    expect(parseAuthHash('')).toBeNull();
    expect(parseAuthHash('#segment-123')).toBeNull();
    expect(parseAuthHash('#access_token=a.b.c')).toBeNull();
  });
});

describe('needsPassword', () => {
  it('sends invite and recovery links on to set a password', () => {
    expect(needsPassword('invite')).toBe(true);
    expect(needsPassword('recovery')).toBe(true);
    expect(needsPassword('magiclink')).toBe(false);
    expect(needsPassword(null)).toBe(false);
  });
});
