'use client';
// client: interactive form, calls supabase.auth.updateUser from the browser

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { getSupabaseBrowserClient } from '@/lib/supabase-browser.js';
import {
  MIN_PASSWORD_LENGTH,
  newPasswordProblem,
  passwordErrorMessage,
} from '@/lib/auth-messages.js';

export function PasswordForm({ next }: { next: string }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState('');

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = newPasswordProblem(password, confirm);
    if (problem) {
      setStatus('error');
      setErrorMessage(problem);
      return;
    }
    setStatus('saving');
    const { error } = await getSupabaseBrowserClient().auth.updateUser({ password });
    if (error) {
      setStatus('error');
      setErrorMessage(passwordErrorMessage(error.message));
      return;
    }
    setStatus('saved');
  }

  if (status === 'saved') {
    return (
      <div className="mt-6">
        <p>Password saved.</p>
        <Link href={next} className="mt-4 inline-block text-blue-700 hover:underline">
          Continue
        </Link>
      </div>
    );
  }

  const saving = status === 'saving';
  const inputClass = 'mt-1 block w-full rounded border border-slate-300 px-3 py-2';
  return (
    <>
      <form onSubmit={handleSubmit} className="mt-6 space-y-4">
        <label className="block">
          <span className="block text-sm font-medium">New password</span>
          <input
            type="password"
            autoComplete="new-password"
            required
            minLength={MIN_PASSWORD_LENGTH}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={saving}
            className={inputClass}
          />
          <span className="mt-1 block text-xs text-slate-500">
            At least {MIN_PASSWORD_LENGTH} characters.
          </span>
        </label>
        <label className="block">
          <span className="block text-sm font-medium">Confirm new password</span>
          <input
            type="password"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            disabled={saving}
            className={inputClass}
          />
        </label>
        <button
          type="submit"
          disabled={saving}
          className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save password'}
        </button>
      </form>
      {status === 'error' && <p className="mt-4 text-red-700">{errorMessage}</p>}
      <p className="mt-8 text-sm text-slate-600">
        <Link href={next} className="text-blue-700 hover:underline">
          Skip for now
        </Link>
      </p>
    </>
  );
}
