/** Shortest password the forms accept. Mirrors the Supabase Auth setting. */
export const MIN_PASSWORD_LENGTH = 10;

/** Plain-language text for a Supabase Auth error on the login page. */
export function loginErrorMessage(message: string): string {
  if (/invalid login credentials/i.test(message)) {
    return 'That email and password don’t match. Check them, or email yourself a sign-in link below.';
  }
  if (/^signups? not allowed/i.test(message)) {
    return 'This email is not recognized. Please contact your publication administrator to request access.';
  }
  if (/rate limit|too many|security purposes/i.test(message)) {
    return 'Too many attempts. Wait a minute and try again.';
  }
  return `Sign-in failed: ${message}`;
}

/** Text for the ?error= value the auth routes add when a link fails. */
export function linkErrorMessage(code: string | null): string | null {
  if (!code) return null;
  if (code === 'link_expired' || /expired|invalid/i.test(code)) {
    return 'That sign-in link has expired or was already used. Sign in below, or email yourself a new link.';
  }
  return 'That sign-in link didn’t work. Sign in below, or email yourself a new link.';
}

/** Checks a new password before it goes to Supabase. Null when it's fine. */
export function newPasswordProblem(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (password !== confirm) return 'The two passwords don’t match.';
  return null;
}

/** Plain-language text for a Supabase Auth error when setting a password. */
export function passwordErrorMessage(message: string): string {
  if (/different from the old password/i.test(message)) {
    return 'That’s your current password. Choose a different one.';
  }
  if (/weak|at least|characters/i.test(message)) {
    return `That password is too weak. Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (/session|not authenticated|jwt/i.test(message)) {
    return 'Your session has ended. Sign in again, then set your password.';
  }
  return `Could not save the password: ${message}`;
}
