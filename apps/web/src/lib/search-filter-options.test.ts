import { describe, expect, it, vi } from 'vitest';
import { buildMeetingTypeOptions, loadSearchFilterOptions } from './search-filter-options.js';

describe('buildMeetingTypeOptions', () => {
  it('labels a slug with its most common board name', () => {
    expect(
      buildMeetingTypeOptions([
        { slug: 'select-board', name: 'Selectboard' },
        { slug: 'select-board', name: 'Select Board' },
        { slug: 'select-board', name: 'Select Board' },
      ]),
    ).toEqual([{ slug: 'select-board', label: 'Select Board' }]);
  });

  it('breaks a tie with the alphabetically first name', () => {
    expect(
      buildMeetingTypeOptions([
        { slug: 'select-board', name: 'Selectboard' },
        { slug: 'select-board', name: 'Select Board' },
      ]),
    ).toEqual([{ slug: 'select-board', label: 'Select Board' }]);
  });

  it('returns one option per slug, sorted by label', () => {
    expect(
      buildMeetingTypeOptions([
        { slug: 'select-board', name: 'Select Board' },
        { slug: 'budget-committee', name: 'Budget Committee' },
        { slug: 'planning-board', name: 'Planning Board' },
        { slug: 'planning-board', name: 'Planning Board' },
      ]).map((o) => o.label),
    ).toEqual(['Budget Committee', 'Planning Board', 'Select Board']);
  });

  it('returns nothing for no boards', () => {
    expect(buildMeetingTypeOptions([])).toEqual([]);
  });
});

type Call = [string, ...unknown[]];

function fakeClient(results: Record<string, { data: unknown; error: { message: string } | null }>) {
  const calls: Call[] = [];
  const client = {
    from(table: string) {
      calls.push(['from', table]);
      const b = {
        select: (cols: string) => (calls.push(['select', table, cols]), b),
        eq: (c: string, v: unknown) => (calls.push(['eq', table, c, v]), b),
        in: (c: string, v: unknown) => (calls.push(['in', table, c, v]), b),
        order: () => Promise.resolve(results[table]),
      };
      return b;
    },
  };
  return { client: client as unknown as Parameters<typeof loadSearchFilterOptions>[0], calls };
}

describe('loadSearchFilterOptions', () => {
  it('scopes towns by publication and queries boards by town ids', async () => {
    const { client, calls } = fakeClient({
      towns: { data: [{ id: 't1', slug: 'union', name: 'Union' }], error: null },
      boards: {
        data: [{ id: 'b1', town_id: 't1', slug: 'select-board', name: 'Select Board' }],
        error: null,
      },
    });
    const out = await loadSearchFilterOptions(client, 'pub1');
    expect(calls).toContainEqual(['eq', 'towns', 'publication_id', 'pub1']);
    expect(calls).toContainEqual(['in', 'boards', 'town_id', ['t1']]);
    expect(out.boards).toEqual([
      { id: 'b1', townId: 't1', slug: 'select-board', name: 'Select Board' },
    ]);
    expect(out.meetingTypes).toEqual([{ slug: 'select-board', label: 'Select Board' }]);
  });

  it('returns empty options and logs when a query fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { client } = fakeClient({
      towns: { data: null, error: { message: 'boom' } },
      boards: { data: null, error: { message: 'boom' } },
    });
    expect(await loadSearchFilterOptions(client, 'pub1')).toEqual({
      towns: [],
      boards: [],
      meetingTypes: [],
    });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
