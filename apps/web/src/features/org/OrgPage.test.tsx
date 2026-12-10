import type { RoleCode } from '@careview/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import type { OrgRecord } from './api';

preloadPages(() => import('@/features/org/OrgPage'));

const branch: OrgRecord = {
  id: '0190a0b0-0000-7000-8000-0000000000b1',
  code: 'HQ',
  name: 'Head Office',
  address: null,
  region: 'NCR',
  archivedAt: null,
  version: 2,
};

function mockBranches(opts: { onCreate?: (body: unknown) => Response | Promise<Response> } = {}) {
  const calls: { create?: unknown; archive?: unknown } = {};
  server.use(
    http.get('/api/v1/org/branches', () => HttpResponse.json({ data: [branch] })),
    http.get('/api/v1/org/departments', () => HttpResponse.json({ data: [] })),
    http.post('/api/v1/org/branches', async ({ request }) => {
      calls.create = await request.json();
      if (opts.onCreate) return opts.onCreate(calls.create);
      return HttpResponse.json({ record: { ...branch, id: 'new', code: 'MNL' } }, { status: 201 });
    }),
    http.post(`/api/v1/org/branches/${branch.id}/archive`, async ({ request }) => {
      calls.archive = await request.json();
      return HttpResponse.json({ record: { ...branch, archivedAt: '2026-12-10T00:00:00.000Z' } });
    }),
  );
  return calls;
}

async function renderBranches(role: RoleCode) {
  renderRoutes(routes, { me: makeMe([role]), initialEntries: ['/hr/org/branches'] });
  await screen.findByText('Head Office');
}

describe('OrgPage', () => {
  it('lists branches under tabs for all five kinds', async () => {
    mockBranches();
    await renderBranches('SUPER_ADMIN');

    expect(screen.getByRole('cell', { name: 'HQ' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'NCR' })).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Branches',
      'Departments',
      'Positions',
      'Cost centers',
      'Employment types',
    ]);
    expect(screen.getByRole('tab', { name: 'Branches' })).toHaveAttribute('aria-selected', 'true');
  });

  it('adds a branch with code and name', async () => {
    const calls = mockBranches();
    await renderBranches('SUPER_ADMIN');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Add branch' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Code'), 'mnl');
    await user.type(within(dialog).getByLabelText('Name'), 'Main');
    await user.click(within(dialog).getByRole('button', { name: 'Add branch' }));

    await screen.findByText('Branch added');
    expect(calls.create).toEqual({ code: 'MNL', name: 'Main' });
  });

  it('asks for the required fields before calling the API', async () => {
    const calls = mockBranches();
    await renderBranches('SUPER_ADMIN');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Add branch' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Add branch' }));

    expect(await within(dialog).findByText('Enter code.')).toBeInTheDocument();
    expect(within(dialog).getByText('Enter name.')).toBeInTheDocument();
    expect(calls.create).toBeUndefined();
  });

  it('explains a duplicate code', async () => {
    mockBranches({
      onCreate: () =>
        HttpResponse.json(
          {
            error: { code: 'CONFLICT', message: 'That code is already in use', correlationId: 'c' },
          },
          { status: 409 },
        ),
    });
    await renderBranches('SUPER_ADMIN');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Add branch' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Code'), 'HQ');
    await user.type(within(dialog).getByLabelText('Name'), 'Another');
    await user.click(within(dialog).getByRole('button', { name: 'Add branch' }));

    expect(
      await within(dialog).findByText('A branch with this code already exists'),
    ).toBeInTheDocument();
  });

  it('archives with a reason and the stored version', async () => {
    const calls = mockBranches();
    await renderBranches('SUPER_ADMIN');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Archive HQ' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Archive branch' }));
    expect(await within(dialog).findByText(/Give a reason/)).toBeInTheDocument();
    expect(calls.archive).toBeUndefined();

    await user.type(within(dialog).getByLabelText(/Reason/), 'Closed office');
    await user.click(within(dialog).getByRole('button', { name: 'Archive branch' }));

    await screen.findByText('Branch archived');
    expect(calls.archive).toEqual({ reason: 'Closed office', version: 2 });
  });

  it('is read-only for a payroll officer', async () => {
    mockBranches();
    await renderBranches('PAYROLL_OFFICER');

    expect(screen.queryByRole('button', { name: /^Add/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Archive/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit/ })).not.toBeInTheDocument();
  });

  it('shows no access without org:read', async () => {
    renderRoutes(routes, { me: makeMe(['EMPLOYEE']), initialEntries: ['/hr/org/branches'] });
    expect(await screen.findByText(/don.t have access/i)).toBeInTheDocument();
  });
});
