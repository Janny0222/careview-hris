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

function renderHome() {
  return renderRoutes(routes, { me: makeMe(['EMPLOYEE']), initialEntries: ['/me'] });
}

describe('EmployeeHome', () => {
  it('shows the own employee number and the visible documents', async () => {
    server.use(
      NO_ATTENDANCE,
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
    function mockToday(data: ReturnType<typeof makeRecord>[], queries: URLSearchParams[] = []) {
      server.use(
        http.get('/api/v1/me/profile', () => HttpResponse.json({ employee: EMPLOYEE })),
        http.get('/api/v1/me/documents', () => HttpResponse.json({ data: [] })),
        http.get('/api/v1/me/attendance', ({ request }) => {
          queries.push(new URL(request.url).searchParams);
          return HttpResponse.json({ data });
        }),
      );
    }

    it('shows today in and out in 12-hour time, and this cutoff so far', async () => {
      const queries: URLSearchParams[] = [];
      mockToday(
        [
          makeRecord({
            workDate: '2026-12-17',
            firstIn: '2026-12-17T09:20:00+08:00',
            lastOut: '2026-12-17T18:00:00+08:00',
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
        ],
        queries,
      );
      renderHome();
      expect(await screen.findByText('8:02 AM')).toBeInTheDocument();
      const today = screen.getByRole('region', { name: 'Today In/Out' });
      expect(within(today).getByText('—')).toBeInTheDocument();
      const cutoff = screen.getByRole('region', { name: 'This cutoff' });
      expect(within(cutoff).getByText('1 day worked')).toBeInTheDocument();
      expect(within(cutoff).getByText('1 late (20 min)')).toBeInTheDocument();
      expect(within(cutoff).getByText('Dec 16, 2026 to Dec 31, 2026')).toBeInTheDocument();
      expect(Object.fromEntries(queries[0]!)).toEqual({ from: '2026-12-16', to: '2026-12-31' });
      expect(screen.getByRole('link', { name: 'View my attendance' })).toHaveAttribute(
        'href',
        '/me/attendance',
      );
    });

    it('shows dashes and no lates when nothing is recorded yet', async () => {
      mockToday([]);
      renderHome();
      const today = await screen.findByRole('region', { name: 'Today In/Out' });
      await within(today).findAllByText('—');
      const cutoff = screen.getByRole('region', { name: 'This cutoff' });
      expect(await within(cutoff).findByText('0 days worked')).toBeInTheDocument();
      expect(within(cutoff).getByText('No late arrivals')).toBeInTheDocument();
    });
  });
});
