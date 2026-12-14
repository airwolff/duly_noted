import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getSupabaseServerClient } from '@/lib/supabase-server.js';
import { resolvePublication } from '@/lib/resolvers.js';
import { SearchInput } from '@/components/search-input.js';
import { SearchFiltersForm } from '@/components/search-filters-form.js';
import {
  describeSearchFilters,
  parseSearchFilters,
  searchFiltersToBody,
  searchFiltersToParams,
} from '@/lib/search-filters.js';
import { SearchResultCard, type SearchResult } from '@/components/search-result-card.js';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

const DEFAULT_MATCH_COUNT = 20;
const SHOW_MORE_MATCH_COUNT = 50;

interface InvokeResponse {
  results?: SearchResult[];
  error?: string;
}

export default async function SearchPage({
  params,
  searchParams,
}: {
  params: Promise<{ publication: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { publication: pSlug } = await params;
  const sp = await searchParams;
  const query = (typeof sp.q === 'string' ? sp.q : '').trim();
  const filters = parseSearchFilters(sp);
  const matchCount = sp.more === '1' ? SHOW_MORE_MATCH_COUNT : DEFAULT_MATCH_COUNT;

  const supabase = await getSupabaseServerClient();
  const publication = await resolvePublication(supabase, pSlug);
  if (!publication) notFound();

  const [{ data: townRows }, { data: boardRows }] = await Promise.all([
    supabase.from('towns').select('slug, name').eq('publication_id', publication.id).order('name'),
    supabase
      .from('boards')
      .select('slug, name, towns!inner(slug, name, publication_id)')
      .eq('towns.publication_id', publication.id)
      .order('name'),
  ]);
  const towns = townRows ?? [];
  const boards = (boardRows ?? []).flatMap((b) => {
    const t = Array.isArray(b.towns) ? b.towns[0] : b.towns;
    return t ? [{ townSlug: t.slug, townName: t.name, slug: b.slug, name: b.name }] : [];
  });
  const filterSummary = describeSearchFilters(filters, {
    towns: new Map(towns.map((t) => [t.slug, t.name])),
    boards: new Map(boards.map((b) => [`${b.townSlug}/${b.slug}`, b.name])),
  });

  let results: SearchResult[] = [];
  let errorMessage: string | null = null;
  if (query.length > 0) {
    const { data, error } = await supabase.functions.invoke<InvokeResponse>('search', {
      body: { query, match_count: matchCount, ...searchFiltersToBody(filters) },
    });
    if (error) {
      errorMessage = error.message || 'Search failed';
    } else {
      results = data?.results ?? [];
    }
  }

  const baseParams = searchFiltersToParams(filters);
  baseParams.set('q', query);
  const retryParams = new URLSearchParams(baseParams);
  const moreParams = new URLSearchParams(baseParams);
  moreParams.set('more', '1');
  const showMoreHref =
    query.length > 0 && results.length === DEFAULT_MATCH_COUNT && sp.more !== '1'
      ? `/${publication.slug}/search?${moreParams.toString()}`
      : null;

  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:px-8">
      <h1 className="font-serif text-4xl font-bold tracking-tight">Search</h1>
      <p className="mt-2 text-stone-600">
        Finds agenda items by keyword and by meaning across every published meeting.
      </p>
      <div className="mt-6">
        <SearchInput defaultQuery={query} />
        <SearchFiltersForm query={query} filters={filters} towns={towns} boards={boards} />
      </div>

      {errorMessage && (
        <div className="mt-8 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          Search failed: {errorMessage}.{' '}
          <Link
            href={`/${publication.slug}/search?${retryParams.toString()}`}
            className="underline"
          >
            Retry
          </Link>
        </div>
      )}

      {query.length > 0 && filterSummary && (
        <p className="mt-6 text-sm text-stone-600">Filtered: {filterSummary}</p>
      )}

      {query.length === 0 && filterSummary && (
        <p className="mt-6 text-stone-600">
          Enter a search term to apply these filters ({filterSummary}).
        </p>
      )}

      {query.length > 0 && !errorMessage && results.length === 0 && (
        <p className="mt-4 text-stone-500">No agenda items matched. Try different words.</p>
      )}

      {results.length > 0 && (
        <>
          <p className="mt-8 text-sm text-stone-500">
            {results.length} {results.length === 1 ? 'result' : 'results'} for “{query}”
          </p>
          <section className="mt-3 space-y-4">
            {results.map((r) => (
              <SearchResultCard key={r.segment_id} result={r} />
            ))}
          </section>
        </>
      )}

      {showMoreHref && (
        <p className="mt-6">
          <Link href={showMoreHref} className="font-medium text-blue-800 hover:underline">
            Show more results
          </Link>
        </p>
      )}
    </main>
  );
}
