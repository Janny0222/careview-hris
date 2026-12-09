import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { makeMe } from '@/test/fixtures';
import { renderWithProviders } from '@/test/render';
import { RequirePermission } from './RequirePermission';

describe('RequirePermission', () => {
  it('renders its children when the user holds the permission', () => {
    renderWithProviders(
      <RequirePermission permission="user:read">
        <p>Secret users list</p>
      </RequirePermission>,
      { me: makeMe(['SUPER_ADMIN']) },
    );
    expect(screen.getByText('Secret users list')).toBeInTheDocument();
    expect(screen.queryByText("You don't have access")).not.toBeInTheDocument();
  });

  it("shows the no-access page when the user lacks the permission", () => {
    renderWithProviders(
      <RequirePermission permission="user:read">
        <p>Secret users list</p>
      </RequirePermission>,
      { me: makeMe(['PAYROLL_OFFICER']) },
    );
    expect(screen.queryByText('Secret users list')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: "You don't have access" })).toBeInTheDocument();
  });

  it('can gate on any of several roles', () => {
    renderWithProviders(
      <RequirePermission anyRole={['PAYROLL_OFFICER', 'SUPER_ADMIN']}>
        <p>Payroll things</p>
      </RequirePermission>,
      { me: makeMe(['BOOKKEEPER']) },
    );
    expect(screen.getByRole('heading', { name: "You don't have access" })).toBeInTheDocument();
  });

  it('shows the no-access page when nobody is signed in', () => {
    renderWithProviders(
      <RequirePermission permission="user:read">
        <p>Secret users list</p>
      </RequirePermission>,
      { me: null },
    );
    expect(screen.getByRole('heading', { name: "You don't have access" })).toBeInTheDocument();
  });
});
