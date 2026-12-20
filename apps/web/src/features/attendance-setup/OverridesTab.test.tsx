import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { ROW } from '@/features/employees/fixtures';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';

preloadPages(() => import('@/features/attendance-setup/SchedulesPage'));

const OVERRIDE = {
  id: '0190a0b0-0000-7000-8000-0000000006b1',
  employeeId: ROW.id,
  workDate: '2026-12-24',
  isRestDay: true,
  startTime: null,
  endTime: null,
  crossesMidnight: false,
  breakMinutes: 0,
  breakPaid: false,
  breakStart: null,
  expectedMinutes: 0,
  reason: 'Christmas Eve off',
};

function mockOverrides() {
  const calls: { create?: Record<string, unknown>; del?: string; listed: (string | null)[] } = {
    listed: [],
  };
  server.use(
    http.get('/api/v1/schedules', () => HttpResponse.json({ data: [] })),
    http.get('/api/v1/employees', () =>
      HttpResponse.json({ data: [ROW], meta: { page: 1, pageSize: 10, total: 1 } }),
    ),
    http.get('/api/v1/schedule-overrides', ({ request }) => {
      calls.listed.push(new URL(request.url).searchParams.get('employeeId'));
      return HttpResponse.json({ data: [OVERRIDE] });
    }),
    http.post('/api/v1/schedule-overrides', async ({ request }) => {
      calls.create = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ record: OVERRIDE }, { status: 201 });
    }),
    http.delete(`/api/v1/schedule-overrides/${OVERRIDE.id}`, () => {
      calls.del = OVERRIDE.id;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return calls;
}

async function openTab() {
  renderRoutes(routes, {
    me: makeMe(['SUPER_ADMIN']),
    initialEntries: ['/attendance/schedules'],
  });
  const user = userEvent.setup();
  await user.click(await screen.findByRole('tab', { name: 'Overrides' }));
  await user.selectOptions(
    await screen.findByLabelText('Employee'),
    await screen.findByRole('option', { name: /Santos/ }),
  );
  return user;
}

describe('OverridesTab', () => {
  it('asks for an employee before listing anything', async () => {
    const calls = mockOverrides();
    renderRoutes(routes, {
      me: makeMe(['SUPER_ADMIN']),
      initialEntries: ['/attendance/schedules'],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Overrides' }));
    expect(await screen.findByText('Choose an employee to see their overrides.')).toBeVisible();
    expect(calls.listed).toEqual([]);
  });

  it("lists one employee's overrides", async () => {
    const calls = mockOverrides();
    await openTab();
    expect(await screen.findByText('Christmas Eve off')).toBeVisible();
    expect(screen.getByText('Rest day')).toBeVisible();
    expect(calls.listed).toEqual([ROW.id]);
  });

  it('adds a rest-day override with a reason', async () => {
    const calls = mockOverrides();
    const user = await openTab();
    await screen.findByText('Christmas Eve off');
    await user.click(screen.getByRole('button', { name: 'New override' }));
    const dialog = await screen.findByRole('dialog');

    fireEvent.change(within(dialog).getByLabelText('Work date'), {
      target: { value: '2026-12-31' },
    });
    await user.click(within(dialog).getByLabelText('Rest day'));
    await user.click(within(dialog).getByRole('button', { name: 'Add override' }));
    expect(await within(dialog).findByText('Enter a reason.')).toBeVisible();

    await user.type(within(dialog).getByLabelText('Reason'), 'Year-end off');
    await user.click(within(dialog).getByRole('button', { name: 'Add override' }));
    await screen.findByText('Override added');
    expect(calls.create).toEqual({
      employeeId: ROW.id,
      workDate: '2026-12-31',
      isRestDay: true,
      reason: 'Year-end off',
    });
  });

  it('deletes after confirmation', async () => {
    const calls = mockOverrides();
    const user = await openTab();
    await screen.findByText('Christmas Eve off');
    await user.click(screen.getByRole('button', { name: 'Remove override of Dec 24, 2026' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove override' }));
    await screen.findByText('Override removed');
    expect(calls.del).toBe(OVERRIDE.id);
  });
});
