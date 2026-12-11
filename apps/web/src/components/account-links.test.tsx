import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AccountLinks } from './account-links.js';

describe('AccountLinks', () => {
  it('renders nothing for a signed-out reader', () => {
    const { container } = render(
      <AccountLinks viewer={{ signedIn: false, isAdmin: false }} home="/demo" />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows Sign out, posting to /auth/signout, for a signed-in non-admin', () => {
    render(<AccountLinks viewer={{ signedIn: true, isAdmin: false }} home="/demo" />);
    const button = screen.getByRole('button', { name: 'Sign out' });
    const form = button.closest('form');
    expect(form).toHaveAttribute('action', '/auth/signout');
    expect(form).toHaveAttribute('method', 'post');
    expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
  });

  it('links signed-in users to set their password, returning to the publication', () => {
    render(<AccountLinks viewer={{ signedIn: true, isAdmin: false }} home="/demo" />);
    expect(screen.getByRole('link', { name: 'Password' })).toHaveAttribute(
      'href',
      '/account/password?next=%2Fdemo',
    );
  });

  it("links admins to the publication's members page", () => {
    render(<AccountLinks viewer={{ signedIn: true, isAdmin: true }} home="/demo" />);
    expect(screen.getByRole('link', { name: 'Admin' })).toHaveAttribute(
      'href',
      '/demo/admin/members',
    );
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });
});
