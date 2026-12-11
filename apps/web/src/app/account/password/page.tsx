import { redirect } from 'next/navigation';
import { getSupabaseServerClient } from '@/lib/supabase-server.js';
import { sanitizeRedirectTo } from '@/lib/redirect-to.js';
import { PasswordForm } from './password-form.js';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

export default async function AccountPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next: rawNext } = await searchParams;
  const next = sanitizeRedirectTo(rawNext);
  const supabase = await getSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    const self = `/account/password?next=${encodeURIComponent(next)}`;
    redirect(`/login?redirectTo=${encodeURIComponent(self)}`);
  }

  return (
    <main className="mx-auto max-w-md p-8">
      <h1 className="text-2xl font-semibold">Set your password</h1>
      <p className="mt-2 text-sm text-slate-600">
        For {user.email}. Next time, sign in with your email and this password.
      </p>
      <PasswordForm next={next} />
    </main>
  );
}
