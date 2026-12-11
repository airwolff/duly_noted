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
    void getSupabaseBrowserClient()
      .auth.setSession({
        access_token: parsed.accessToken,
        refresh_token: parsed.refreshToken,
      })
      .then(({ error }) => {
        if (error) {
          window.location.assign('/login?error=link_expired');
        } else if (needsPassword(parsed.type)) {
          window.location.assign(`/account/password?next=${encodeURIComponent(here)}`);
        } else {
          window.location.reload();
        }
      });
  }, []);
  return null;
}
