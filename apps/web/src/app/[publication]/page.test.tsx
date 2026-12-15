import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('notFound');
  },
}));
vi.mock('@/lib/supabase-server.js', () => ({ getSupabaseServerClient: async () => ({}) }));
vi.mock('@/lib/resolvers.js', () => ({
  resolvePublication: async () => ({ id: 'p1', slug: 'demo', name: 'Demo News' }),
}));
vi.mock('@/lib/search-filter-options.js', () => ({
  loadSearchFilterOptions: async () => ({
    towns: [{ id: 't1', slug: 'union', name: 'Union' }],
    boards: [{ id: 'b1', townId: 't1', slug: 'select-board', name: 'Select Board' }],
    meetingTypes: [{ slug: 'select-board', label: 'Select Board' }],
  }),
}));

import PublicationPage from './page.js';

describe('publication homepage', () => {
  it('renders a search form that submits to the search route, with filters', async () => {
    const ui = await PublicationPage({ params: Promise.resolve({ publication: 'demo' }) });
    const { container } = render(ui);
    const form = container.querySelector('form');
    expect(form).toHaveAttribute('action', '/demo/search');
    expect(form).toHaveAttribute('method', 'GET');
    expect(screen.getByLabelText('Meeting type')).toHaveAttribute('form', 'search-form');
    expect(screen.getByLabelText('Town')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Union' })).toHaveAttribute('href', '/demo/union');
  });
});
