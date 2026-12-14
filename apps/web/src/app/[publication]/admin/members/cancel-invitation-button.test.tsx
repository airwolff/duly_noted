import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CancelInvitationButton } from './cancel-invitation-button.js';

const refresh = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
}));

vi.mock('@/lib/supabase-browser.js', () => ({
  SUPABASE_URL: 'https://project.supabase.test',
  SUPABASE_ANON_KEY: 'anon-key',
  getSupabaseBrowserClient: () => ({
    auth: {
      getSession: () => Promise.resolve({ data: { session: { access_token: 'caller-jwt' } } }),
    },
  }),
}));

const INVITATION_ID = '00000000-0000-0000-0000-0000000000c1';

function respond(status: number, body: unknown) {
  const fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('CancelInvitationButton', () => {
  beforeEach(() => {
    refresh.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for confirmation, and Keep backs out without a request', () => {
    const fetchMock = respond(200, { ok: true });
    render(<CancelInvitationButton invitationId={INVITATION_ID} email="a@example.test" />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel the invitation for a@example.test' }),
    );
    expect(screen.getByText('This removes their access. You can invite them again.')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(
      screen.getByRole('button', { name: 'Cancel the invitation for a@example.test' }),
    ).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the invitation id with the session JWT, then refreshes the page', async () => {
    const fetchMock = respond(200, { ok: true, account_deleted: true });
    render(<CancelInvitationButton invitationId={INVITATION_ID} email="a@example.test" />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel the invitation for a@example.test' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm cancelling the invitation for a@example.test' }),
    );

    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      'https://project.supabase.test/functions/v1/cancel-invitation',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ invitation_id: INVITATION_ID }),
        headers: expect.objectContaining({ Authorization: 'Bearer caller-jwt' }),
      }),
    );
  });

  it('explains a refusal for someone who has already signed in', async () => {
    respond(409, { error: 'already_signed_in' });
    render(<CancelInvitationButton invitationId={INVITATION_ID} email="a@example.test" />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel the invitation for a@example.test' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Confirm cancelling the invitation for a@example.test' }),
    );

    expect(
      await screen.findByText("They've already signed in, so the invitation can't be cancelled."),
    ).toBeVisible();
    expect(refresh).not.toHaveBeenCalled();
  });
});
