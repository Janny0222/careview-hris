import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '@/app/router';
import { makeRecord } from '@/features/attendance/fixtures';
import { DOCUMENT, EMPLOYEE } from '@/features/employees/fixtures';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';

preloadPages(() => import('@/features/dashboard/EmployeeHome'));

// Today is Dec 18, 2026 in Manila (only Date is faked; timers stay real).
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-18T04:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

const NO_ATTENDANCE = http.get('/api/v1/me/attendance', () => HttpResponse.json({ data: [] }));
const NO_PERIOD = http.get('/api/v1/me/attendance/current-period', () =>
  HttpResponse.json({ period: null }),
);

function renderHome() {
  return renderRoutes(routes, { me: makeMe(['EMPLOYEE']), initialEntries: ['/me'] });
}

describe('EmployeeHome', () => {
  it('shows the own employee number and the visible documents', async () => {
    server.use(
      NO_ATTENDANCE,
      NO_PERIOD,
      http.get('/api/v1/me/profile', () => HttpResponse.json({ employee: EMPLOYEE })),
      http.get('/api/v1/me/documents', () => HttpResponse.json({ data: [DOCUMENT] })),
    );
    renderHome();

    expect(await screen.findByText('0007')).toBeInTheDocument();
    expect(screen.getByText('Maria Lopez Santos')).toBeInTheDocument();
    expect(await screen.findByText('Employment contract')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download Employment contract' })).toHaveAttribute(
      'href',
      `/api/v1/me/documents/${DOCUMENT.id}/download`,
    );
  });

  it('explains an account that is not linked to an employee record', async () => {
    server.use(
      NO_ATTENDANCE,
      NO_PERIOD,
      http.get('/api/v1/me/profile', () =>
        HttpResponse.json(
          { error: { code: 'NOT_FOUND', message: 'No employee record is linked to your account' } },
          { status: 404 },
        ),
      ),
      http.get('/api/v1/me/documents', () => HttpResponse.json({ data: [] })),
    );
    renderHome();

    expect(
      await screen.findByText('Your account is not linked to an employee record yet.'),
    ).toBeInTheDocument();
  });

  describe('attendance tiles', () => {
    const PERIOD = { id: 'p1', startDate: '2026-12-14', endDate: '2026-12-20', status: 'OPEN' };

    /** Serves the records that fall inside the asked range, and records each query. */
    function mockTiles(
      period: typeof PERIOD | null,
      all: ReturnType<typeof makeRecord>[],
      queries: URLSearchParams[] = [],
    ) {
      server.use(
        http.get('/api/v1/me/profile', () => HttpResponse.json({ employee: EMPLOYEE })),
        http.get('/api/v1/me/documents', () => HttpResponse.json({ data: [] })),
        http.get('/api/v1/me/attendance/current-period', () => HttpResponse.json({ period })),
        http.get('/api/v1/me/attendance', ({ request }) => {
          const q = new URL(request.url).searchParams;
          queries.push(q);
          const from = q.get('from')!;
          const to = q.get('to')!;
          return HttpResponse.json({
            data: all.filter((r) => r.workDate >= from && r.workDate <= to),
          });
        }),
      );
    }

    const RECORDS = [
      makeRecord({
        workDate: '2026-12-15',
        firstIn: '2026-12-15T09:20:00+08:00',
        lastOut: '2026-12-15T18:00:00+08:00',
        lateMin: 20,
        workedMin: 460,
      }),
      makeRecord({
        workDate: '2026-12-18',
        firstIn: '2026-12-18T08:02:00+08:00',
        lastOut: null,
        lateMin: 0,
        workedMin: 0,
        flags: ['INCOMPLETE'],
      }),
      // Outside the period: must not count.
      makeRecord({ workDate: '2026-12-10', lateMin: 5, workedMin: 480 }),
    ];

    it('shows today in and out in 12-hour time, and the payroll period from the API (not a guessed half-month)', async () => {
      const queries: URLSearchParams[] = [];
      mockTiles(PERIOD, RECORDS, queries);
      renderHome();
      expect(await screen.findByText('8:02 AM')).toBeInTheDocument();
      const today = screen.getByRole('region', { name: 'Today In/Out' });
      expect(within(today).getByText('—')).toBeInTheDocument();
      const cutoff = screen.getByRole('region', { name: 'This cutoff' });
      expect(await within(cutoff).findByText('1 day worked')).toBeInTheDocument();
      expect(within(cutoff).getByText('1 late (20 min)')).toBeInTheDocument();
      expect(within(cutoff).getByText('Dec 14, 2026 to Dec 20, 2026')).toBeInTheDocument();
      expect(queries.map((q) => Object.fromEntries(q))).toContainEqual({
        from: '2026-12-14',
        to: '2026-12-20',
      });
      expect(screen.getByRole('link', { name: 'View my attendance' })).toHaveAttribute(
        'href',
        '/me/attendance',
      );
    });

    it('shows a neutral "No cutoff set" state and asks for no range when no period covers today', async () => {
      const queries: URLSearchParams[] = [];
      mockTiles(null, RECORDS, queries);
      renderHome();
      expect(await screen.findByText('8:02 AM')).toBeInTheDocument();
      const cutoff = screen.getByRole('region', { name: 'This cutoff' });
      expect(await within(cutoff).findByText('No cutoff set')).toBeInTheDocument();
      expect(within(cutoff).queryByText(/days? worked/)).toBeNull();
      // Only today's own query; no guessed cutoff range.
      expect(queries.map((q) => Object.fromEntries(q))).toEqual([
        { from: '2026-12-18', to: '2026-12-18' },
      ]);
    });

    it('shows dashes and no lates when nothing is recorded yet', async () => {
      mockTiles(PERIOD, []);
      renderHome();
      const today = await screen.findByRole('region', { name: 'Today In/Out' });
      await within(today).findAllByText('—');
      const cutoff = screen.getByRole('region', { name: 'This cutoff' });
      expect(await within(cutoff).findByText('0 days worked')).toBeInTheDocument();
      expect(within(cutoff).getByText('No late arrivals')).toBeInTheDocument();
    });
  });
});
