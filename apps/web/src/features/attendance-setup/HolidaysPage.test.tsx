import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { BRANCH } from '@/features/employees/fixtures';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { HOLIDAY, LOCAL_HOLIDAY } from './fixtures';

preloadPages(() => import('@/features/attendance-setup/HolidaysPage'));

function mockHolidays(opts: { createError?: boolean } = {}) {
  const calls: {
    years: string[];
    create?: Record<string, unknown>;
    update?: Record<string, unknown>;
    del?: string;
  } = { years: [] };
  server.use(
    http.get('/api/v1/holidays', ({ request }) => {
      const year = new URL(request.url).searchParams.get('year') ?? '';
      calls.years.push(year);
      return HttpResponse.json({ data: year === '2026' ? [HOLIDAY, LOCAL_HOLIDAY] : [] });
    }),
    http.get('/api/v1/org/branches', () =>
      HttpResponse.json({ data: [{ ...BRANCH, archivedAt: null, version: 1 }] }),
    ),
    http.post('/api/v1/holidays', async ({ request }) => {
      calls.create = (await request.json()) as Record<string, unknown>;
      if (opts.createError) {
        return HttpResponse.json(
          {
            error: {
              code: 'CONFLICT',
              message: 'A holiday with that date, name and branch already exists',
            },
          },
          { status: 409 },
        );
      }
      return HttpResponse.json({ record: HOLIDAY }, { status: 201 });
    }),
    http.patch(`/api/v1/holidays/${HOLIDAY.id}`, async ({ request }) => {
      calls.update = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ record: HOLIDAY });
    }),
    http.delete(`/api/v1/holidays/${HOLIDAY.id}`, () => {
      calls.del = HOLIDAY.id;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return calls;
}

async function renderPage(perms?: Parameters<typeof makeMe>[1]) {
  renderRoutes(routes, {
    me: makeMe(['SUPER_ADMIN'], perms),
    initialEntries: ['/attendance/holidays?year=2026'],
  });
  await screen.findByText('Christmas Day');
}

describe('HolidaysPage', () => {
  it('lists the year in date order with type badges, branch and source', async () => {
    mockHolidays();
    await renderPage();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows[0]).toHaveTextContent('Head Office Foundation Day');
    expect(within(rows[0]!).getByText('Local')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Head Office')).toBeInTheDocument();
    expect(rows[1]).toHaveTextContent('Christmas Day');
    expect(within(rows[1]!).getByText('Regular')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Proclamation No. TEST-1')).toBeInTheDocument();
  });

  it('loads another year', async () => {
    const calls = mockHolidays();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Next year' }));
    expect(await screen.findByText('No holidays in 2027')).toBeVisible();
    expect(calls.years).toContain('2027');
  });

  it('has no write buttons without holiday:manage', async () => {
    mockHolidays();
    await renderPage({ permissions: ['holiday:read'] });
    expect(screen.queryByRole('button', { name: 'Add holiday' })).not.toBeInTheDocument();
  });

  it('requires the proclamation reference for a national holiday', async () => {
    const calls = mockHolidays();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add holiday' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2026-12-30' } });
    await user.type(within(dialog).getByLabelText('Name'), 'Rizal Day');
    await user.selectOptions(within(dialog).getByLabelText('Type'), 'REGULAR');
    await user.click(within(dialog).getByRole('button', { name: 'Add holiday' }));
    expect(
      await within(dialog).findByText(
        'Regular and special holidays need the proclamation reference',
      ),
    ).toBeVisible();
    expect(calls.create).toBeUndefined();

    await user.type(within(dialog).getByLabelText('Source reference'), 'Proclamation No. TEST-2');
    await user.click(within(dialog).getByRole('button', { name: 'Add holiday' }));
    await screen.findByText('Holiday added');
    expect(calls.create).toEqual({
      date: '2026-12-30',
      name: 'Rizal Day',
      holidayType: 'REGULAR',
      sourceReference: 'Proclamation No. TEST-2',
    });
  });

  it('needs a branch for a local holiday and sends no branch for others', async () => {
    const calls = mockHolidays();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add holiday' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByLabelText('Branch')).not.toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2026-06-01' } });
    await user.type(within(dialog).getByLabelText('Name'), 'Anniversary');
    await user.selectOptions(within(dialog).getByLabelText('Type'), 'LOCAL');
    await user.click(within(dialog).getByRole('button', { name: 'Add holiday' }));
    expect(await within(dialog).findByText('A local holiday needs a branch')).toBeVisible();

    await user.selectOptions(await within(dialog).findByLabelText('Branch'), BRANCH.id);
    await user.click(within(dialog).getByRole('button', { name: 'Add holiday' }));
    await screen.findByText('Holiday added');
    expect(calls.create).toEqual({
      date: '2026-06-01',
      name: 'Anniversary',
      holidayType: 'LOCAL',
      branchId: BRANCH.id,
    });
  });

  it('shows a duplicate as a form error', async () => {
    mockHolidays({ createError: true });
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add holiday' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2026-12-25' } });
    await user.type(within(dialog).getByLabelText('Name'), 'Christmas Day');
    await user.selectOptions(within(dialog).getByLabelText('Type'), 'COMPANY');
    await user.click(within(dialog).getByRole('button', { name: 'Add holiday' }));
    expect(
      await within(dialog).findByText('A holiday with that date, name and branch already exists'),
    ).toBeVisible();
  });

  it('edits a holiday but not its type', async () => {
    const calls = mockHolidays();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit Christmas Day' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Type')).toBeDisabled();
    const name = within(dialog).getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Christmas');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Holiday saved');
    expect(calls.update).toEqual({ name: 'Christmas', version: 1 });
  });

  it('deletes after confirmation', async () => {
    const calls = mockHolidays();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Delete Christmas Day' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete holiday' }));
    await screen.findByText('Holiday deleted');
    expect(calls.del).toBe(HOLIDAY.id);
  });
});
