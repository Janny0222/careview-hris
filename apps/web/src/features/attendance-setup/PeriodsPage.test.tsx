import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { APPROVED_PERIOD, PERIOD } from './fixtures';

preloadPages(() => import('@/features/attendance-setup/PeriodsPage'));

function mockPeriods(opts: { createError?: Response } = {}) {
  const calls: { create?: Record<string, unknown>; update?: Record<string, unknown> } = {};
  server.use(
    http.get('/api/v1/payroll-periods', () =>
      HttpResponse.json({ data: [PERIOD, APPROVED_PERIOD] }),
    ),
    http.post('/api/v1/payroll-periods', async ({ request }) => {
      calls.create = (await request.json()) as Record<string, unknown>;
      if (opts.createError) return opts.createError;
      return HttpResponse.json({ record: PERIOD }, { status: 201 });
    }),
    http.patch(`/api/v1/payroll-periods/${PERIOD.id}`, async ({ request }) => {
      calls.update = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ record: PERIOD });
    }),
  );
  return calls;
}

async function renderPage(perms?: Parameters<typeof makeMe>[1]) {
  renderRoutes(routes, {
    me: makeMe(['SUPER_ADMIN'], perms),
    initialEntries: ['/attendance/periods'],
  });
  await screen.findByText('2026-12A');
}

describe('PeriodsPage', () => {
  it('lists periods with dates, pay date and attendance status', async () => {
    mockPeriods();
    await renderPage();
    const open = screen.getByRole('row', { name: /2026-12A/ });
    expect(within(open).getByText('Semi-monthly')).toBeInTheDocument();
    expect(within(open).getByText('Dec 1, 2026 to Dec 15, 2026')).toBeInTheDocument();
    expect(within(open).getByText('Dec 20, 2026')).toBeInTheDocument();
    expect(within(open).getByText('Open')).toBeInTheDocument();
    const approved = screen.getByRole('row', { name: /2026-11B/ });
    expect(within(approved).getByText('Approved')).toBeInTheDocument();
    expect(within(open).getByRole('button', { name: 'Approve 2026-12A' })).toBeInTheDocument();
    expect(within(approved).getByRole('button', { name: 'Reopen 2026-11B' })).toBeInTheDocument();
  });

  it('is read-only without payroll_period:manage', async () => {
    mockPeriods();
    await renderPage({ permissions: ['payroll_period:read'] });
    expect(screen.queryByRole('button', { name: 'New period' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Approve|Reopen) / })).not.toBeInTheDocument();
  });

  it('creates a period', async () => {
    const calls = mockPeriods();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New period' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Code'), '2026-12B');
    fireEvent.change(within(dialog).getByLabelText('Start date'), {
      target: { value: '2026-12-16' },
    });
    fireEvent.change(within(dialog).getByLabelText('End date'), {
      target: { value: '2026-12-31' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Create period' }));
    await screen.findByText('Period created');
    expect(calls.create).toEqual({
      code: '2026-12B',
      frequency: 'SEMI_MONTHLY',
      startDate: '2026-12-16',
      endDate: '2026-12-31',
    });
  });

  it('checks the dates before calling the API', async () => {
    const calls = mockPeriods();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New period' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Create period' }));
    expect(await within(dialog).findByText('Enter a code.')).toBeVisible();
    expect(within(dialog).getByText('Enter a start date.')).toBeVisible();

    await user.type(within(dialog).getByLabelText('Code'), 'X');
    fireEvent.change(within(dialog).getByLabelText('Start date'), {
      target: { value: '2026-12-31' },
    });
    fireEvent.change(within(dialog).getByLabelText('End date'), {
      target: { value: '2026-12-01' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Create period' }));
    expect(
      await within(dialog).findByText('The period must not end before it starts'),
    ).toBeVisible();
    expect(calls.create).toBeUndefined();
  });

  it('shows an overlap as a form error', async () => {
    mockPeriods({
      createError: HttpResponse.json(
        { error: { code: 'PERIOD_OVERLAP', message: 'The dates overlap another payroll period' } },
        { status: 409 },
      ),
    });
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New period' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Code'), 'DUP');
    fireEvent.change(within(dialog).getByLabelText('Start date'), {
      target: { value: '2026-12-10' },
    });
    fireEvent.change(within(dialog).getByLabelText('End date'), {
      target: { value: '2026-12-20' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Create period' }));
    expect(
      await within(dialog).findByText('The dates overlap another payroll period'),
    ).toBeVisible();
  });

  it('edits an open period with its version and sends only what changed', async () => {
    const calls = mockPeriods();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit 2026-12A' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Pay date'), {
      target: { value: '2026-12-22' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Period saved');
    expect(calls.update).toEqual({ payDate: '2026-12-22', version: 1 });
  });

  it('does not offer editing an approved period', async () => {
    mockPeriods();
    await renderPage();
    const button = screen.getByRole('button', { name: 'Edit 2026-11B' });
    expect(button).toBeDisabled();
  });
});
