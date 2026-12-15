import { MARKER_TYPES } from '@duly-noted/shared';
import type { SearchFilters } from '@/lib/search-filters.js';
import { SEARCH_FORM_ID } from './search-input.js';

const TYPE_LABELS = {
  VOTE: 'Vote',
  PUBLIC_COMMENT: 'Public comment',
  AGENDA_ITEM: 'Agenda item',
  DISCUSSION: 'Discussion',
  PROCEDURE: 'Procedure',
} as const;

export interface FilterTown {
  slug: string;
  name: string;
}
export interface FilterMeetingType {
  slug: string;
  label: string;
}

const F = { form: SEARCH_FORM_ID } as const;
const FIELD =
  'rounded-md border border-stone-300 bg-white px-3 py-2 text-sm focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700';

export function SearchFiltersForm({
  query,
  filters,
  towns,
  meetingTypes,
}: {
  query: string;
  filters: SearchFilters;
  towns: FilterTown[];
  meetingTypes: FilterMeetingType[];
}) {
  const clearHref = query ? `?q=${encodeURIComponent(query)}` : '?';

  return (
    <details
      className="mt-4 rounded-md border border-stone-200 bg-stone-50 p-4"
      open={hasAny(filters)}
    >
      <summary className="cursor-pointer text-sm font-medium text-stone-700">Filters</summary>
      <div className="mt-4 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm text-stone-700">
            Town
            <select
              {...F}
              name="town"
              defaultValue={filters.town ?? ''}
              className={`mt-1 block w-full ${FIELD}`}
            >
              <option value="">All towns</option>
              {towns.map((t) => (
                <option key={t.slug} value={t.slug}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm text-stone-700">
            Meeting type
            <select
              {...F}
              name="board"
              defaultValue={filters.board ?? ''}
              className={`mt-1 block w-full ${FIELD}`}
            >
              <option value="">All meeting types</option>
              {meetingTypes.map((m) => (
                <option key={m.slug} value={m.slug}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm text-stone-700">
            From
            <input
              {...F}
              type="date"
              name="from"
              defaultValue={filters.from ?? ''}
              className={`mt-1 block w-full ${FIELD}`}
            />
          </label>
          <label className="block text-sm text-stone-700">
            To
            <input
              {...F}
              type="date"
              name="to"
              defaultValue={filters.to ?? ''}
              className={`mt-1 block w-full ${FIELD}`}
            />
          </label>
        </div>
        <fieldset>
          <legend className="text-sm text-stone-700">Item type</legend>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {MARKER_TYPES.map((t) => (
              <label key={t} className="flex items-center gap-1.5 text-sm text-stone-700">
                <input
                  {...F}
                  type="checkbox"
                  name="types"
                  value={t}
                  defaultChecked={filters.types?.includes(t) ?? false}
                />
                {TYPE_LABELS[t]}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex items-center gap-4">
          <button
            {...F}
            type="submit"
            className="rounded-md bg-blue-800 px-4 py-2 text-sm font-medium text-white transition hover:bg-blue-900"
          >
            Apply
          </button>
          {hasAny(filters) && (
            <a href={clearHref} className="text-sm text-blue-800 hover:underline">
              Clear filters
            </a>
          )}
        </div>
      </div>
    </details>
  );
}

function hasAny(f: SearchFilters): boolean {
  return Boolean(f.town || f.board || f.from || f.to || (f.types && f.types.length > 0));
}
