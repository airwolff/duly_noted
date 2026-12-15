import { MARKER_TYPES, type MarkerType } from '@duly-noted/shared';

export interface SearchFilters {
  town?: string;
  board?: string;
  from?: string;
  to?: string;
  types?: MarkerType[];
}

type RawParams = Record<string, string | string[] | undefined>;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Matches the Edge Function's slug cap.
const MAX_SLUG_LENGTH = 64;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Plural labels used in the filter summary line. */
export const TYPE_FILTER_LABELS: Record<MarkerType, string> = {
  VOTE: 'Votes',
  PUBLIC_COMMENT: 'Public comment',
  AGENDA_ITEM: 'Agenda items',
  DISCUSSION: 'Discussion',
  PROCEDURE: 'Procedure',
};

function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

function all(v: string | string[] | undefined): string[] {
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

function validSlug(v: string | undefined): string | undefined {
  return v !== undefined && v.length <= MAX_SLUG_LENGTH && SLUG.test(v) ? v : undefined;
}

function validDate(v: string | undefined): string | undefined {
  if (v === undefined) return undefined;
  const m = ISO_DATE.exec(v);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  const real = dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
  return real ? v : undefined;
}

export function parseSearchFilters(sp: RawParams): SearchFilters {
  const out: SearchFilters = {};

  let town = validSlug(first(sp.town));
  const rawBoard = first(sp.board);
  if (rawBoard !== undefined) {
    if (rawBoard.includes('/')) {
      // Legacy `<town>/<board>` form: the slash form's town wins.
      const parts = rawBoard.split('/');
      const bTown = validSlug(parts[0]);
      const bBoard = validSlug(parts[1]);
      if (parts.length === 2 && bTown && bBoard) {
        town = bTown;
        out.board = bBoard;
      }
    } else {
      const board = validSlug(rawBoard);
      if (board) out.board = board;
    }
  }
  if (town) out.town = town;

  const from = validDate(first(sp.from));
  const to = validDate(first(sp.to));
  if (from && to && from > to) {
    // Contradictory range: drop both rather than guess which one is wrong.
  } else {
    if (from) out.from = from;
    if (to) out.to = to;
  }

  const types = [
    ...new Set(
      all(sp.types).filter((t): t is MarkerType => (MARKER_TYPES as readonly string[]).includes(t)),
    ),
  ];
  if (types.length > 0) out.types = types;

  return out;
}

export function searchFiltersToParams(f: SearchFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.town) p.set('town', f.town);
  if (f.board) p.set('board', f.board);
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  for (const t of f.types ?? []) p.append('types', t);
  return p;
}

/** Body fields for the search Edge Function: bare slugs, absent filters omitted. */
export function searchFiltersToBody(f: SearchFilters): SearchFilters {
  const body: SearchFilters = {};
  if (f.town) body.town = f.town;
  if (f.board) body.board = f.board;
  if (f.from) body.from = f.from;
  if (f.to) body.to = f.to;
  if (f.types && f.types.length > 0) body.types = f.types;
  return body;
}

function formatDay(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * One-line summary of the active filters, or null when none are set.
 * `names.meetingTypes` maps a board slug to its meeting-type label.
 */
export function describeSearchFilters(
  f: SearchFilters,
  names: { towns: Map<string, string>; meetingTypes: Map<string, string> },
): string | null {
  const parts: string[] = [];
  if (f.town) parts.push(names.towns.get(f.town) ?? f.town);
  if (f.board) parts.push(names.meetingTypes.get(f.board) ?? f.board);
  if (f.from && f.to) parts.push(`${formatDay(f.from)} – ${formatDay(f.to)}`);
  else if (f.from) parts.push(`From ${formatDay(f.from)}`);
  else if (f.to) parts.push(`Through ${formatDay(f.to)}`);
  if (f.types && f.types.length > 0)
    parts.push(f.types.map((t) => TYPE_FILTER_LABELS[t]).join(', '));
  return parts.length > 0 ? parts.join(' · ') : null;
}
