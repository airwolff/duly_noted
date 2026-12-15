import { describe, expect, it } from 'vitest';
import { buildMeetingTypeOptions } from './search-filter-options.js';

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
