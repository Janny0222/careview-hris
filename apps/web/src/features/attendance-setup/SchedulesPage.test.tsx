import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { DAY_SCHEDULE, NIGHT_SCHEDULE, SCHEDULE_ID } from './fixtures';

preloadPages(() => import('@/features/attendance-setup/SchedulesPage'));

interface Calls {
  create?: Record<string, unknown>;
  update?: Record<string, unknown>;
  archive?: Record<string, unknown>;
}

function mockSchedules(opts: { onCreate?: () => Response } = {}): Calls {
  const calls: Calls = {};
  server.use(
    http.get('/api/v1/schedules', () =>
      HttpResponse.json({ data: [DAY_SCHEDULE, NIGHT_SCHEDULE] }),
    ),
    http.get(`/api/v1/schedules/${SCHEDULE_ID}`, () => HttpResponse.json({ record: DAY_SCHEDULE })),
    http.post('/api/v1/schedules', async ({ request }) => {
      calls.create = (await request.json()) as Record<string, unknown>;
      if (opts.onCreate) return opts.onCreate();
      return HttpResponse.json({ record: DAY_SCHEDULE }, { status: 201 });
    }),
    http.patch(`/api/v1/schedules/${SCHEDULE_ID}`, async ({ request }) => {
      calls.update = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ record: DAY_SCHEDULE });
    }),
    http.post(`/api/v1/schedules/${SCHEDULE_ID}/archive`, async ({ request }) => {
      calls.archive = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ record: { ...DAY_SCHEDULE, active: false } });
    }),
  );
  return calls;
}

async function renderPage(permissions?: Parameters<typeof makeMe>[1]) {
  renderRoutes(routes, {
    me: makeMe(['SUPER_ADMIN'], permissions),
    initialEntries: ['/attendance/schedules'],
  });
  await screen.findByText('Day shift');
}

type Day = Record<string, unknown>;
const daysOf = (body: Record<string, unknown> | undefined) => body?.days as Day[];

describe('SchedulesPage', () => {
  it('lists schedules with their type and status', async () => {
    mockSchedules();
    await renderPage();
    expect(screen.getByRole('cell', { name: 'DAY' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Fixed' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: /Rotating, 3 days/ })).toBeInTheDocument();
    expect(screen.getByText('Archived')).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Schedules',
      'Assignments',
      'Overrides',
    ]);
  });

  it('hides the write buttons without schedule:manage', async () => {
    mockSchedules();
    await renderPage({ permissions: ['schedule:read'] });
    expect(screen.queryByRole('button', { name: 'New schedule' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit DAY' })).not.toBeInTheDocument();
  });

  it('creates a fixed schedule sending all seven weekdays with explicit rest days', async () => {
    const calls = mockSchedules();
    await renderPage();
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'New schedule' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Code'), 'OFC');
    await user.type(within(dialog).getByLabelText('Name'), 'Office hours');
    await user.click(within(dialog).getByRole('button', { name: 'Create schedule' }));

    await screen.findByText('Schedule created');
    const days = daysOf(calls.create);
    expect(days).toHaveLength(7);
    expect(days.map((d) => d.dayKey)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(days[0]).toMatchObject({
      isRestDay: false,
      startTime: '09:00',
      endTime: '18:00',
      breakMinutes: 60,
      breakPaid: false,
      expectedMinutes: 480,
    });
    expect(days[5]).toEqual({ dayKey: 6, isRestDay: true });
    expect(days[6]).toEqual({ dayKey: 7, isRestDay: true });
    expect(calls.create).toMatchObject({
      code: 'OFC',
      name: 'Office hours',
      shiftType: 'FIXED',
      otEligible: true,
      ndEligible: true,
    });
    expect(calls.create).not.toHaveProperty('rotationLengthDays');
  });

  it('suggests expected minutes from the times minus the unpaid break until edited', async () => {
    mockSchedules();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New schedule' }));
    const dialog = await screen.findByRole('dialog');

    const expected = within(dialog).getByLabelText('Mon expected minutes') as HTMLInputElement;
    expect(expected.value).toBe('480');
    fireEvent.change(within(dialog).getByLabelText('Mon end'), { target: { value: '20:00' } });
    expect(expected.value).toBe('600');

    fireEvent.change(expected, { target: { value: '590' } });
    fireEvent.change(within(dialog).getByLabelText('Mon end'), { target: { value: '19:00' } });
    expect(expected.value).toBe('590');
  });

  it('shows an overnight badge when the end is not after the start', async () => {
    mockSchedules();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New schedule' }));
    const dialog = await screen.findByRole('dialog');
    const monday = within(dialog).getByRole('group', { name: 'Mon' });

    expect(within(monday).queryByText('Overnight')).not.toBeInTheDocument();
    fireEvent.change(within(monday).getByLabelText('Mon start'), { target: { value: '22:00' } });
    fireEvent.change(within(monday).getByLabelText('Mon end'), { target: { value: '06:00' } });
    expect(within(monday).getByText('Overnight')).toBeInTheDocument();
    // 22:00 to 06:00 is 8 h, less the 60 min unpaid break.
    expect((within(monday).getByLabelText('Mon expected minutes') as HTMLInputElement).value).toBe(
      '420',
    );
  });

  it('creates a rotating schedule with one row per rotation day', async () => {
    const calls = mockSchedules();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New schedule' }));
    const dialog = await screen.findByRole('dialog');

    await user.type(within(dialog).getByLabelText('Code'), 'ROT');
    await user.type(within(dialog).getByLabelText('Name'), 'Rotation');
    await user.selectOptions(within(dialog).getByLabelText('Shift type'), 'ROTATING');
    fireEvent.change(within(dialog).getByLabelText('Rotation length (days)'), {
      target: { value: '3' },
    });
    expect(within(dialog).getByRole('group', { name: 'Day 3' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('group', { name: 'Day 4' })).not.toBeInTheDocument();

    await user.click(within(dialog).getByLabelText('Day 3 rest day'));
    await user.click(within(dialog).getByRole('button', { name: 'Create schedule' }));

    await screen.findByText('Schedule created');
    expect(calls.create).toMatchObject({ shiftType: 'ROTATING', rotationLengthDays: 3 });
    const days = daysOf(calls.create);
    expect(days.map((d) => d.dayKey)).toEqual([1, 2, 3]);
    expect(days[2]).toEqual({ dayKey: 3, isRestDay: true });
  });

  it('shows a taken code as a field error', async () => {
    mockSchedules({
      onCreate: () =>
        HttpResponse.json(
          { error: { code: 'CONFLICT', message: 'That schedule code is already in use' } },
          { status: 409 },
        ),
    });
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New schedule' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Code'), 'DAY');
    await user.type(within(dialog).getByLabelText('Name'), 'Again');
    await user.click(within(dialog).getByRole('button', { name: 'Create schedule' }));

    expect(await within(dialog).findByText('That schedule code is already in use')).toBeVisible();
    expect(within(dialog).getByLabelText('Code')).toHaveAttribute('aria-invalid', 'true');
  });

  it('asks for the required fields before calling the API', async () => {
    const calls = mockSchedules();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New schedule' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Create schedule' }));

    expect(await within(dialog).findByText('Enter a code.')).toBeVisible();
    expect(within(dialog).getByText('Enter a name.')).toBeVisible();
    expect(calls.create).toBeUndefined();
  });

  it('edits a schedule: loads its days and saves with the row version', async () => {
    const calls = mockSchedules();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit DAY' }));
    const dialog = await screen.findByRole('dialog');

    const name = await within(dialog).findByLabelText('Name');
    expect(name).toHaveValue('Day shift');
    expect(within(dialog).getByLabelText('Code')).toBeDisabled();
    expect(within(dialog).getByLabelText('Shift type')).toBeDisabled();
    expect(within(dialog).getByLabelText('Sat rest day')).toBeChecked();
    await user.clear(name);
    await user.type(name, 'Day shift v2');
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await screen.findByText('Schedule saved');
    expect(calls.update).toMatchObject({ name: 'Day shift v2', version: 3 });
    expect(daysOf(calls.update)).toHaveLength(7);
  });

  it('archives with an optional reason', async () => {
    const calls = mockSchedules();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Archive DAY' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByLabelText(/Reason/), 'Replaced by OFC');
    await user.click(within(dialog).getByRole('button', { name: 'Archive schedule' }));

    await screen.findByText('Schedule archived');
    expect(calls.archive).toEqual({ version: 3, reason: 'Replaced by OFC' });
  });
});
