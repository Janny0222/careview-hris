import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { EMP_A, makeDetail, makeRecord } from './fixtures';

preloadPages(() => import('@/features/attendance/EmployeeAttendanceCalendar'));

const RECORDS = [
  makeRecord({
    workDate: '2026-12-01',
    flags: ['PRESENT'],
    lateMin: 0,
    firstIn: '2026-12-01T08:58:00+08:00',
  }),
  makeRecord({ workDate: '2026-12-03' }),
  makeRecord({
    workDate: '2026-12-04',
    flags: ['ABSENT'],
    firstIn: null,
    lastOut: null,
    status: 'OK',
  }),
  makeRecord({
    workDate: '2026-12-05',
    flags: ['REST_DAY'],
    firstIn: null,
    lastOut: null,
    restDay: true,
  }),
  makeRecord({
    workDate: '2026-12-08',
    flags: ['HOLIDAY'],
    firstIn: null,
    lastOut: null,
  }),
  makeRecord({
    workDate: '2026-12-09',
    flags: ['INCOMPLETE'],
    firstIn: '2026-12-09T09:00:00+08:00',
    lastOut: null,
    status: 'PENDING_REVIEW',
  }),
  makeRecord({
    workDate: '2026-12-10',
    flags: ['PRESENT', 'LATE', 'OT_UNAPPROVED'],
    approved: true,
  }),
];

function mockApi() {
  const queries: URLSearchParams[] = [];
  server.use(
    http.get('/api/v1/employees', () =>
      HttpResponse.json({ data: [], meta: { page: 1, pageSize: 10, total: 0 } }),
    ),
    http.get('/api/v1/attendance/records', ({ request }) => {
      queries.push(new URL(request.url).searchParams);
      return HttpResponse.json({
        data: RECORDS,
        meta: { page: 1, pageSize: 100, total: RECORDS.length },
      });
    }),
    http.get('/api/v1/attendance/records/:employeeId/:workDate', () =>
      HttpResponse.json(makeDetail()),
    ),
  );
  return queries;
}

function renderPage(path = `/attendance/calendar/${EMP_A}?month=2026-12`) {
  renderRoutes(routes, { me: makeMe(['SUPER_ADMIN']), initialEntries: [path] });
}

describe('EmployeeAttendanceCalendar', () => {
  it('shows the month with a badge per day, by doc 09 status', async () => {
    const queries = mockApi();
    renderPage();
    await screen.findByRole('button', { name: /^Dec 3, 2026: Late/ });
    expect(screen.getByRole('heading', { name: 'December 2026' })).toBeInTheDocument();
    expect(Object.fromEntries(queries[0]!)).toMatchObject({
      employeeId: EMP_A,
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(
      screen.getByRole('button', { name: 'Dec 3, 2026: Late, 09:12 to 18:05' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Dec 1, 2026: Present, 08:58 to 18:05' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dec 4, 2026: Absent' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dec 5, 2026: Rest day' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dec 8, 2026: Holiday' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Dec 9, 2026: Missing punch, 09:00 to --:--' }),
    ).toBeInTheDocument();
  });

  it('marks a locked day and counts extra flags', async () => {
    mockApi();
    renderPage();
    const cell = await screen.findByRole('button', { name: /^Dec 10, 2026/ });
    expect(within(cell).getByLabelText('Locked period')).toBeInTheDocument();
    expect(within(cell).getByText('+1 more')).toBeInTheDocument();
  });

  it('moves between months', async () => {
    const queries = mockApi();
    renderPage();
    await screen.findByRole('button', { name: /^Dec 3, 2026/ });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Next month' }));
    await screen.findByRole('heading', { name: 'January 2027' });
    await waitFor(() => expect(queries.some((q) => q.get('from') === '2027-01-01')).toBe(true));
  });

  it('opens the record drawer for a day', async () => {
    mockApi();
    renderPage();
    await userEvent.setup().click(await screen.findByRole('button', { name: /^Dec 3, 2026/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Reyes, Ana' });
    expect(await within(drawer).findByText(/DAY: 09:00 to 18:00/)).toBeInTheDocument();
  });

  it('asks for an employee when none is chosen', async () => {
    mockApi();
    renderPage('/attendance/calendar');
    expect(await screen.findByText('Pick an employee')).toBeInTheDocument();
  });

  it('is not available without attendance:read:all', async () => {
    mockApi();
    renderRoutes(routes, {
      me: makeMe(['BOOKKEEPER']),
      initialEntries: [`/attendance/calendar/${EMP_A}`],
    });
    expect(await screen.findByText("You don't have access")).toBeInTheDocument();
  });
});
