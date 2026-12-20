import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { EMP_A, UNMATCHED } from './fixtures';

preloadPages(() => import('@/features/attendance/UnmatchedLogsPage'));

function mockApi(relink?: Response) {
  const calls: { relink?: Record<string, unknown> } = {};
  server.use(
    http.get('/api/v1/attendance/unmatched-logs', () =>
      HttpResponse.json({ data: UNMATCHED, meta: { page: 1, pageSize: 25, total: 2 } }),
    ),
    http.post('/api/v1/attendance/unmatched-logs/relink', async ({ request }) => {
      calls.relink = (await request.json()) as Record<string, unknown>;
      return (
        relink ??
        HttpResponse.json({
          linked: 4,
          skippedLocked: 1,
          skippedNotEmployed: 0,
          employees: [{ employeeId: EMP_A, employeeNo: '0999', logCount: 4 }],
          jobIds: [],
        })
      );
    }),
  );
  return calls;
}

async function renderPage(overrides?: Parameters<typeof makeMe>[1]) {
  renderRoutes(routes, {
    me: makeMe(['SUPER_ADMIN'], overrides),
    initialEntries: ['/attendance/unmatched'],
  });
  await screen.findByRole('row', { name: /0999/ });
}

describe('UnmatchedLogsPage', () => {
  it('lists the numbers with their logs and who they match now, in 24-hour times', async () => {
    mockApi();
    await renderPage();
    const row = screen.getByRole('row', { name: /0999/ });
    expect(within(row).getByText('Lim, Cara (0999)')).toBeInTheDocument();
    expect(within(row).getByText('Dec 2, 2026 08:58')).toBeInTheDocument();
    expect(within(row).getByText('Dec 3, 2026 18:01')).toBeInTheDocument();
    const none = screen.getByRole('row', { name: /0888/ });
    expect(within(none).getByText('No employee has this number')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Re-link 0888' })).toBeDisabled();
  });

  it('re-links one number and reports what happened', async () => {
    const calls = mockApi();
    await renderPage();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Re-link 0999' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Linked 4 logs for 1 employee. Not linked: 1 log on a locked period.',
    );
    expect(calls.relink).toEqual({ employeeNoRaw: '0999' });
  });

  it('re-links every matching number', async () => {
    const calls = mockApi();
    await renderPage();
    await userEvent.setup().click(screen.getByRole('button', { name: /Re-link all matching/ }));
    await screen.findByRole('status');
    expect(calls.relink).toEqual({});
  });

  it('shows a failed re-link', async () => {
    mockApi(
      HttpResponse.json(
        { error: { code: 'INVALID_STATE', message: 'Nothing can be linked right now' } },
        { status: 409 },
      ),
    );
    await renderPage();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Re-link 0999' }));
    expect(await screen.findByText('Nothing can be linked right now')).toBeVisible();
  });

  it('hides the page without attendance:manage', async () => {
    mockApi();
    renderRoutes(routes, {
      me: makeMe(['SUPER_ADMIN'], { permissions: ['attendance:read:all'] }),
      initialEntries: ['/attendance/unmatched'],
    });
    expect(await screen.findByText("You don't have access")).toBeInTheDocument();
  });
});
