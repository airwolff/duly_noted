'use client';
// client: two-step confirm state, reads the session from the browser and
// posts directly to the cancel-invitation Edge Function. Server Actions are
// avoided for the same reason as invite-form (apps/web/CLAUDE.md §3).

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  SUPABASE_ANON_KEY,
  SUPABASE_URL,
  getSupabaseBrowserClient,
} from '@/lib/supabase-browser.js';

interface CancelResponse {
  ok?: boolean;
  account_deleted?: boolean;
  error?: string;
  detail?: string;
}

function describeError(code: string): string {
  switch (code) {
    case 'already_signed_in':
      return "They've already signed in, so the invitation can't be cancelled.";
    case 'not_found':
      return 'This invitation no longer exists. Reload the page.';
    case 'unauthenticated':
      return 'Your session has expired. Sign in again.';
    case 'network_error':
      return 'Could not reach the server. Check your connection and retry.';
    default:
      return `Cancel failed: ${code}`;
  }
}

export function CancelInvitationButton({
  invitationId,
  email,
}: {
  invitationId: string;
  email: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<'idle' | 'confirming' | 'cancelling' | 'error'>('idle');
  const [message, setMessage] = useState('');

  async function cancel() {
    setStatus('cancelling');
    setMessage('');

    const supabase = getSupabaseBrowserClient();
    const { data: sessionData } = await supabase.auth.getSession();
    const session = sessionData.session;
    if (!session) {
      setStatus('error');
      setMessage(describeError('unauthenticated'));
      return;
    }

    let response: Response;
    try {
      response = await fetch(`${SUPABASE_URL}/functions/v1/cancel-invitation`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({ invitation_id: invitationId }),
      });
    } catch {
      setStatus('error');
      setMessage(describeError('network_error'));
      return;
    }

    let body: CancelResponse = {};
    try {
      body = (await response.json()) as CancelResponse;
    } catch {
      setStatus('error');
      setMessage(describeError('invalid_response'));
      return;
    }

    if (!response.ok || !body.ok) {
      setStatus('error');
      const described = describeError(body.error ?? 'cancel_failed');
      setMessage(body.detail ? `${described} (${body.detail})` : described);
      return;
    }

    router.refresh();
  }

  if (status === 'confirming' || status === 'cancelling') {
    return (
      <div className="space-y-1">
        <p className="text-slate-700">This removes their access. You can invite them again.</p>
        <div className="space-x-3">
          <button
            type="button"
            onClick={cancel}
            disabled={status === 'cancelling'}
            aria-label={`Confirm cancelling the invitation for ${email}`}
            className="text-red-700 hover:underline disabled:opacity-50"
          >
            {status === 'cancelling' ? 'Cancelling…' : 'Confirm cancel'}
          </button>
          <button
            type="button"
            onClick={() => setStatus('idle')}
            disabled={status === 'cancelling'}
            className="text-slate-700 hover:underline disabled:opacity-50"
          >
            Keep
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={() => setStatus('confirming')}
        aria-label={`Cancel the invitation for ${email}`}
        className="text-red-700 hover:underline"
      >
        Cancel
      </button>
      {status === 'error' && message && <p className="text-red-700">{message}</p>}
    </div>
  );
}
