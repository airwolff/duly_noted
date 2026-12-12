'use client';
// client: reads window.location.hash, which never reaches the server, to
// finish sign-in from an invite email link (see lib/auth-hash.ts).

import { useEffect } from 'react';
import { needsPassword, parseAuthHash } from '@/lib/auth-hash.js';
import { getSupabaseBrowserClient } from '@/lib/supabase-browser.js';

export function AuthHashHandler() {
  useEffect(() => {
    const parsed = parseAuthHash(window.location.hash);
    if (!parsed) return;
    const here = window.location.pathname + window.location.search;
    // Drop the tokens from the address bar and history either way.
    window.history.replaceState(null, '', here);

    if (parsed.kind === 'error') {
      window.location.assign(`/login?error=${encodeURIComponent(parsed.code)}`);
      return;
    }
    const supabase = getSupabaseBrowserClient();
    void supabase.auth
      .setSession({
        access_token: parsed.accessToken,
        refresh_token: parsed.refreshToken,
      })
      .then(async ({ error }) => {
        if (error) {
          window.location.assign('/login?error=link_expired');
          return;
        }
        // Apply any invitation waiting for this account (fix-brief A10).
        // Logged, never blocks sign-in.
        const { error: resolveError } = await supabase.rpc('resolve_pending_invitations');
        if (resolveError) {
          console.warn('auth-hash: resolve_pending_invitations failed', resolveError);
        }
        if (needsPassword(parsed.type)) {
          window.location.assign(`/account/password?next=${encodeURIComponent(here)}`);
        } else {
          window.location.reload();
        }
      });
  }, []);
  return null;
}
