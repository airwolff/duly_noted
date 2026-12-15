import { describe, expect, it } from 'vitest';
import {
  describeSearchFilters,
  parseSearchFilters,
  searchFiltersToParams,
  searchFiltersToBody,
  type SearchFilters,
} from './search-filters.js';

function roundTrip(f: SearchFilters): SearchFilters {
  const params = searchFiltersToParams(f);
  const sp: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    sp[key] = all.length === 1 ? (all[0] as string) : all;
  }
  return parseSearchFilters(sp);
}

describe('parseSearchFilters', () => {
  it('round-trips a full filter set', () => {
    const f: SearchFilters = {
      town: 'union',
      board: 'select-board',
      from: '2026-06-01',
      to: '2026-12-31',
      types: ['VOTE', 'PROCEDURE'],
    };
    expect(roundTrip(f)).toEqual(f);
  });

  it('round-trips a town-only filter and empty filters', () => {
    expect(roundTrip({ town: 'union' })).toEqual({ town: 'union' });
    expect(roundTrip({})).toEqual({});
  });

  it('writes board as town/board and types as repeated keys', () => {
    const p = searchFiltersToParams({
      town: 'union',
      board: 'select-board',
      types: ['VOTE', 'PROCEDURE'],
    });
    expect(p.get('board')).toBe('union/select-board');
    expect(p.has('town')).toBe(false);
    expect(p.getAll('types')).toEqual(['VOTE', 'PROCEDURE']);
  });

  it('drops invalid values silently', () => {
    expect(parseSearchFilters({ from: '2026-13-01' })).toEqual({});
    expect(parseSearchFilters({ from: '2026-02-30' })).toEqual({});
    expect(parseSearchFilters({ types: 'BOGUS' })).toEqual({});
    expect(parseSearchFilters({ types: ['VOTE', 'BOGUS'] })).toEqual({ types: ['VOTE'] });
    expect(parseSearchFilters({ board: 'nonslash' })).toEqual({});
    expect(parseSearchFilters({ town: 'Bad Slug!' })).toEqual({});
    expect(parseSearchFilters({ board: 'a/b/c' })).toEqual({});
  });

  it('drops both dates when from is after to', () => {
    expect(parseSearchFilters({ from: '2026-12-01', to: '2026-01-01' })).toEqual({});
  });

  it('lets board set the town, overriding a conflicting town', () => {
    expect(parseSearchFilters({ board: 'union/select-board', town: 'thomaston' })).toEqual({
      town: 'union',
      board: 'select-board',
    });
  });

  it('keeps a valid town when board is invalid', () => {
    expect(parseSearchFilters({ town: 'union', board: 'nonslash' })).toEqual({ town: 'union' });
  });

  it('deduplicates types and takes the first of repeated scalars', () => {
    expect(parseSearchFilters({ types: ['VOTE', 'VOTE'], town: ['union', 'x'] })).toEqual({
      types: ['VOTE'],
      town: 'union',
    });
  });
});

describe('searchFiltersToBody', () => {
  it('omits absent filters and sends bare slugs', () => {
    expect(searchFiltersToBody({})).toEqual({});
    expect(searchFiltersToBody({ town: 'union', board: 'select-board', types: ['VOTE'] })).toEqual({
      town: 'union',
      board: 'select-board',
      types: ['VOTE'],
    });
    expect(Object.keys(searchFiltersToBody({ from: '2026-01-01' }))).toEqual(['from']);
  });
});

describe('describeSearchFilters', () => {
  const names = {
    towns: new Map([['union', 'Union']]),
    boards: new Map([['union/select-board', 'Select Board']]),
  };

  it('returns null when no filters are set', () => {
    expect(describeSearchFilters({}, names)).toBeNull();
  });

  it('describes a full filter set', () => {
    expect(
      describeSearchFilters(
        {
          town: 'union',
          board: 'select-board',
          from: '2026-06-01',
          to: '2026-12-31',
          types: ['VOTE'],
        },
        names,
      ),
    ).toBe('Union · Select Board · Jun 1, 2026 – Dec 31, 2026 · Votes');
  });

  it('describes open-ended dates and falls back to slugs', () => {
    expect(describeSearchFilters({ town: 'x', from: '2026-06-01' }, names)).toBe(
      'x · From Jun 1, 2026',
    );
    expect(describeSearchFilters({ to: '2026-06-01' }, names)).toBe('Through Jun 1, 2026');
  });
});
