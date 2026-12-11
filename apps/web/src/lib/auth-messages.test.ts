import { describe, it, expect } from 'vitest';
import {
  MIN_PASSWORD_LENGTH,
  linkErrorMessage,
  loginErrorMessage,
  newPasswordProblem,
  passwordErrorMessage,
} from './auth-messages.js';

describe('loginErrorMessage', () => {
  it('explains a wrong email or password', () => {
    expect(loginErrorMessage('Invalid login credentials')).toMatch(/don’t match/);
  });
  it('keeps the invitation message for unknown emails', () => {
    expect(loginErrorMessage('Signups not allowed for otp')).toMatch(/not recognized/);
  });
  it('explains rate limits', () => {
    expect(loginErrorMessage('Request rate limit reached')).toMatch(/Too many attempts/);
  });
  it('passes anything else through', () => {
    expect(loginErrorMessage('boom')).toBe('Sign-in failed: boom');
  });
});

describe('linkErrorMessage', () => {
  it('is null without an error', () => {
    expect(linkErrorMessage(null)).toBeNull();
  });
  it('explains expired links', () => {
    expect(linkErrorMessage('otp_expired')).toMatch(/expired/);
    expect(linkErrorMessage('link_expired')).toMatch(/expired/);
  });
  it('has a generic message otherwise', () => {
    expect(linkErrorMessage('missing_code')).toMatch(/didn’t work/);
  });
});

describe('newPasswordProblem', () => {
  const ok = 'x'.repeat(MIN_PASSWORD_LENGTH);
  it('rejects short passwords', () => {
    expect(newPasswordProblem(ok.slice(1), ok.slice(1))).toMatch(/at least/);
  });
  it('rejects a mismatched confirmation', () => {
    expect(newPasswordProblem(ok, `${ok}y`)).toMatch(/don’t match/);
  });
  it('accepts a long enough, matching password', () => {
    expect(newPasswordProblem(ok, ok)).toBeNull();
  });
});

describe('passwordErrorMessage', () => {
  it('explains reusing the current password', () => {
    expect(passwordErrorMessage('New password should be different from the old password.')).toMatch(
      /current password/,
    );
  });
  it('explains a weak password', () => {
    expect(passwordErrorMessage('Password should be at least 10 characters.')).toMatch(/too weak/);
  });
  it('explains an ended session', () => {
    expect(passwordErrorMessage('Auth session missing!')).toMatch(/session has ended/);
  });
});
