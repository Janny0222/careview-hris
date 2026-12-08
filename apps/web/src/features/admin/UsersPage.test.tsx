import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import type { UserDto } from './api';

const existing: UserDto = {
  id: '0190a0b0-0000-7000-8000-0000000000a1',
  email: 'payroll@example.test',
  status: 'ACTIVE',
  roles: ['PAYROLL_OFFICER'],
  employeeId: null,
  mfaEnabled: true,
  lastLoginAt: null,
  version: 1,
};

function mockUsersApi() {
  const calls: { create?: unknown; roles?: unknown; disable?: unknown; me: number } = { me: 0 };
  server.use(
    http.get('/api/v1/auth/me', () => {
      calls.me += 1;
      return HttpResponse.json(makeMe(['SUPER_ADMIN']));
    }),
    http.get('/api/v1/users', () =>
      HttpResponse.json({ data: [existing], meta: { page: 1, pageSize: 25, total: 1 } }),
    ),
    http.post('/api/v1/users', async ({ request }) => {
      calls.create = await request.json();
      return HttpResponse.json(
        {
          user: { ...existing, id: 'new', email: 'new.hire@example.test', roles: ['EMPLOYEE'] },
          activationLink: 'https://hris.example.com/activate#token=tok_123',
          activationToken: 'tok_123',
        },
        { status: 201 },
      );
    }),
    http.put(`/api/v1/users/${existing.id}/roles`, async ({ request }) => {
      calls.roles = await request.json();
      return HttpResponse.json({ roles: ['BOOKKEEPER'] });
    }),
    http.post(`/api/v1/users/${existing.id}/disable`, async ({ request }) => {
      calls.disable = await request.json();
      return HttpResponse.json({ user: { ...existing, status: 'DISABLED' } });
    }),
  );
  return calls;
}

async function renderUsers() {
  renderRoutes(routes, { me: makeMe(['SUPER_ADMIN']), initialEntries: ['/hr/users'] });
  await screen.findByText('payroll@example.test');
}

describe('UsersPage', () => {
  it('creates a user and shows the one-time activation link from the API', async () => {
    const calls = mockUsersApi();
    await renderUsers();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Create user' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Email'), 'New.Hire@Example.test');
    await user.click(within(dialog).getByRole('button', { name: 'Create user' }));

    expect(
      await within(dialog).findByText(
        /Share this one-time link with the user/,
        {},
        { timeout: 5000 },
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Activation link')).toHaveValue(
      'https://hris.example.com/activate#token=tok_123',
    );
    expect(calls.create).toEqual({ email: 'new.hire@example.test', roles: ['EMPLOYEE'] });
  });

  it('changes roles with a reason', async () => {
    const calls = mockUsersApi();
    await renderUsers();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Actions for payroll@example.test' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Change roles' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByLabelText('Payroll officer'));
    await user.click(within(dialog).getByLabelText('Bookkeeper'));
    await user.click(within(dialog).getByRole('button', { name: 'Save roles' }));
    expect(await within(dialog).findByText(/Give a reason/)).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText(/Reason/), 'Moved to accounting');
    await user.click(within(dialog).getByRole('button', { name: 'Save roles' }));

    await screen.findByText('Roles updated for payroll@example.test');
    expect(calls.roles).toEqual({ roles: ['BOOKKEEPER'], reason: 'Moved to accounting' });
    // The signed-in user is refetched in case they changed their own roles.
    await waitFor(() => expect(calls.me).toBeGreaterThan(0));
  });

  it('disables a user with a reason', async () => {
    const calls = mockUsersApi();
    await renderUsers();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Actions for payroll@example.test' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Disable' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Reason/), 'Left the company');
    await user.click(within(dialog).getByRole('button', { name: 'Disable user' }));

    await screen.findByText('payroll@example.test disabled');
    expect(calls.disable).toEqual({ reason: 'Left the company' });
    await waitFor(() => expect(calls.me).toBeGreaterThan(0));
  });
});
