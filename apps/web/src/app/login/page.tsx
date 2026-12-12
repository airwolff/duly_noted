'use client';
// client: interactive form, calls supabase.auth sign-in methods from the browser

import { Suspense, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { sanitizeRedirectTo } from '@/lib/redirect-to.js';
import { getSupabaseBrowserClient } from '@/lib/supabase-browser.js';
import { linkErrorMessage, loginErrorMessage } from '@/lib/auth-messages.js';

type Status = 'idle' | 'working' | 'link-sent' | 'error';

function LoginForm() {
  const searchParams = useSearchParams();
  const redirectTo = sanitizeRedirectTo(searchParams.get('redirectTo'));
  const linkError = linkErrorMessage(searchParams.get('error'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [errorMessage, setErrorMessage] = useState('');

  async function signInWithPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus('working');
    const supabase = getSupabaseBrowserClient();
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      setStatus('error');
      setErrorMessage(loginErrorMessage(error.message));
      return;
    }
    // Apply any invitation waiting for this account before the first page
    // renders (fix-brief A10). Logged, never blocks sign-in.
    const { error: resolveError } = await supabase.rpc('resolve_pending_invitations');
    if (resolveError) console.warn('login: resolve_pending_invitations failed', resolveError);
    // A full navigation, so server components render with the new cookie.
    window.location.assign(redirectTo);
  }

  // Forgot password, or never set one: sign in by email, then land on the
  // set-password page, which links back to where they were going.
  async function emailSignInLink() {
    if (!email) {
      setStatus('error');
      setErrorMessage('Enter your email first.');
      return;
    }
    setStatus('working');
    const next = `/account/password?next=${encodeURIComponent(redirectTo)}`;
    const { error } = await getSupabaseBrowserClient().auth.signInWithOtp({
      email,
      options: {
        emailRedirectTo: `${window.location.origin}/auth/callback?redirectTo=${encodeURIComponent(next)}`,
        shouldCreateUser: false,
      },
    });
    if (error) {
      setStatus('error');
      setErrorMessage(loginErrorMessage(error.message));
      return;
    }
    setStatus('link-sent');
  }

  const working = status === 'working';
  const inputClass = 'mt-1 block w-full rounded border border-slate-300 px-3 py-2';

  return (
    <main className="mx-auto max-w-md p-8">
      <h1 className="text-2xl font-semibold">Sign in</h1>
      <p className="mt-2 text-sm text-slate-600">
        Accounts are by invitation. Meetings are free to browse without signing in.
      </p>
      {linkError && status === 'idle' && <p className="mt-4 text-red-700">{linkError}</p>}
      <form onSubmit={signInWithPassword} className="mt-6 space-y-4">
        <label className="block">
          <span className="block text-sm font-medium">Email</span>
          <input
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={working}
            className={inputClass}
          />
        </label>
        <label className="block">
          <span className="block text-sm font-medium">Password</span>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={working}
            className={inputClass}
          />
        </label>
        <button
          type="submit"
          disabled={working}
          className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-50"
        >
          {working ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      {status === 'error' && <p className="mt-4 text-red-700">{errorMessage}</p>}
      <div className="mt-8 border-t border-slate-200 pt-6 text-sm text-slate-600">
        {status === 'link-sent' ? (
          <p>
            Check your email and click the link to sign in. It can take a minute to arrive. You can
            set a new password after.
          </p>
        ) : (
          <p>
            Forgot your password, or haven&apos;t set one yet?{' '}
            <button
              type="button"
              onClick={() => void emailSignInLink()}
              disabled={working}
              className="text-blue-700 underline-offset-2 hover:underline disabled:opacity-50"
            >
              Email me a sign-in link
            </button>
          </p>
        )}
      </div>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
