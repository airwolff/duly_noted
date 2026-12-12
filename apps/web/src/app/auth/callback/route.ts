import { NextResponse, type NextRequest } from 'next/server';
import { getSupabaseServerClient } from '@/lib/supabase-server.js';
import { sanitizeRedirectTo } from '@/lib/redirect-to.js';

export const runtime = 'edge';

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const redirectTo = sanitizeRedirectTo(url.searchParams.get('redirectTo'));

  if (!code) {
    return NextResponse.redirect(new URL('/login?error=missing_code', request.url));
  }

  const supabase = await getSupabaseServerClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    const target = new URL('/login', request.url);
    target.searchParams.set('error', error.message);
    return NextResponse.redirect(target);
  }

  // Apply any invitation waiting for this account now, not at the next
  // token refresh (fix-brief A10). Logged, never blocks sign-in.
  const { error: resolveError } = await supabase.rpc('resolve_pending_invitations');
  if (resolveError) {
    console.warn('auth/callback: resolve_pending_invitations failed', resolveError);
  }

  return NextResponse.redirect(new URL(redirectTo, request.url));
}
