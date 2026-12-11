import Link from 'next/link';
import type { Viewer } from '@/lib/viewer.js';

/**
 * Account links for the publication header (sprint item 5a): nothing for
 * signed-out readers; "Password" and "Sign out" for signed-in users; and
 * "Admin" for admins of this publication.
 */
export function AccountLinks({ viewer, home }: { viewer: Viewer; home: string }) {
  if (!viewer.signedIn) return null;
  return (
    <nav aria-label="Account" className="flex items-center gap-4 text-sm">
      {viewer.isAdmin && (
        <Link href={`${home}/admin/members`} className="text-stone-600 hover:text-stone-900">
          Admin
        </Link>
      )}
      <Link
        href={`/account/password?next=${encodeURIComponent(home)}`}
        className="text-stone-600 hover:text-stone-900"
      >
        Password
      </Link>
      <form action="/auth/signout" method="post">
        <button type="submit" className="text-stone-600 hover:text-stone-900">
          Sign out
        </button>
      </form>
    </nav>
  );
}
