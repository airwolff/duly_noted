/**
 * Supabase sends admin-created links (the invite email from invite-user)
 * through the implicit flow: after verifying, it redirects to the site with
 * the session in the URL fragment, e.g. `#access_token=…&refresh_token=…
 * &type=invite`, or `#error=access_denied&error_code=otp_expired…` when the
 * link is stale. The server never sees a fragment, so AuthHashHandler reads
 * it in the browser. PKCE links (login page) use ?code= and /auth/callback.
 */
export type AuthHash =
  | { kind: 'session'; accessToken: string; refreshToken: string; type: string | null }
  | { kind: 'error'; code: string };

export function parseAuthHash(hash: string): AuthHash | null {
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const accessToken = params.get('access_token');
  const refreshToken = params.get('refresh_token');
  if (accessToken && refreshToken) {
    return { kind: 'session', accessToken, refreshToken, type: params.get('type') };
  }
  const error = params.get('error_code') ?? params.get('error');
  if (error) return { kind: 'error', code: error };
  return null;
}

/** Link types that should go on to choose a password after signing in. */
export function needsPassword(type: string | null): boolean {
  return type === 'invite' || type === 'recovery';
}
