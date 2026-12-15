import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getSupabaseServerClient } from '@/lib/supabase-server.js';
import { resolvePublication } from '@/lib/resolvers.js';
import { loadSearchFilterOptions } from '@/lib/search-filter-options.js';
import { SearchInput } from '@/components/search-input.js';
import { SearchFiltersForm } from '@/components/search-filters-form.js';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

export default async function PublicationPage({
  params,
}: {
  params: Promise<{ publication: string }>;
}) {
  const { publication: pubSlug } = await params;
  const supabase = await getSupabaseServerClient();
  const publication = await resolvePublication(supabase, pubSlug);
  if (!publication) notFound();

  const { towns, boards, meetingTypes } = await loadSearchFilterOptions(supabase, publication.id);

  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:px-8">
      <h1 className="font-serif text-4xl font-bold tracking-tight">{publication.name}</h1>
      <p className="mt-3 max-w-prose text-lg leading-relaxed text-stone-600">
        Local government meetings, summarized. Each meeting is broken into its agenda items, and
        every item links to the moment in the video where it was discussed.
      </p>
      <div className="mt-8">
        <SearchInput action={`/${publication.slug}/search`} />
        <SearchFiltersForm query="" filters={{}} towns={towns} meetingTypes={meetingTypes} />
      </div>
      <div className="mt-10 space-y-8">
        {towns.map((t) => (
          <section key={t.id}>
            <h2 className="text-sm font-semibold uppercase tracking-wide text-stone-500">
              <Link href={`/${publication.slug}/${t.slug}`} className="hover:underline">
                {t.name}
              </Link>
            </h2>
            <ul className="mt-3 grid gap-3 sm:grid-cols-2">
              {boards
                .filter((b) => b.townId === t.id)
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((b) => (
                  <li key={b.id}>
                    <Link
                      href={`/${publication.slug}/${t.slug}/${b.slug}`}
                      className="block rounded-lg border border-stone-200 bg-white p-5 shadow-sm transition hover:border-stone-300 hover:shadow"
                    >
                      <span className="font-serif text-xl font-semibold">{b.name}</span>
                      <span className="mt-1 block text-sm text-blue-800">Browse meetings →</span>
                    </Link>
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
    </main>
  );
}
