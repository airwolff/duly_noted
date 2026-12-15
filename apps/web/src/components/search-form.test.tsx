import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SearchInput, SEARCH_FORM_ID } from './search-input.js';
import { SearchFiltersForm } from './search-filters-form.js';

const towns = [{ slug: 'alpha', name: 'Alpha' }];
const meetingTypes = [
  { slug: 'planning-board', label: 'Planning Board' },
  { slug: 'select-board', label: 'Select Board' },
];

function renderBoth(query = 'budget', filters = {}) {
  return render(
    <>
      <SearchInput defaultQuery={query} />
      <SearchFiltersForm
        query={query}
        filters={filters}
        towns={towns}
        meetingTypes={meetingTypes}
      />
    </>,
  );
}

describe('search box and filters share one form', () => {
  it('renders a single form, with no hidden filter or q inputs', () => {
    const { container } = renderBoth('budget', { town: 'alpha', types: ['VOTE'] });
    expect(container.querySelectorAll('form')).toHaveLength(1);
    expect(container.querySelectorAll('input[type="hidden"]')).toHaveLength(0);
  });

  it('attaches every filter control and Apply to the search form', () => {
    const { container } = renderBoth();
    const form = container.querySelector('form');
    expect(form).toHaveAttribute('id', SEARCH_FORM_ID);
    const controls = [
      screen.getByLabelText('Town'),
      screen.getByLabelText('Meeting type'),
      screen.getByLabelText('From'),
      screen.getByLabelText('To'),
      screen.getByLabelText('Vote'),
      screen.getByRole('button', { name: 'Apply' }),
    ];
    for (const c of controls) expect(c).toHaveAttribute('form', SEARCH_FORM_ID);
    // jsdom resolves the form owner from the form attribute.
    expect((screen.getByLabelText('Town') as HTMLSelectElement).form).toBe(form);
    expect((screen.getByRole('button', { name: 'Apply' }) as HTMLButtonElement).form).toBe(form);
  });

  it('renders one meeting-type option per slug, plus All', () => {
    renderBoth('budget', { board: 'select-board' });
    const sel = screen.getByLabelText('Meeting type') as HTMLSelectElement;
    expect([...sel.options].map((o) => [o.value, o.textContent])).toEqual([
      ['', 'All meeting types'],
      ['planning-board', 'Planning Board'],
      ['select-board', 'Select Board'],
    ]);
    expect(sel.value).toBe('select-board');
    expect(sel.querySelectorAll('optgroup')).toHaveLength(0);
  });

  it('hides Clear filters when no filter is set', () => {
    renderBoth('road paving');
    expect(screen.queryByRole('link', { name: 'Clear filters' })).toBeNull();
  });

  it('Clear filters keeps the query', () => {
    renderBoth('road paving', { town: 'alpha' });
    expect(screen.getByRole('link', { name: 'Clear filters' })).toHaveAttribute(
      'href',
      '?q=road%20paving',
    );
  });
});
