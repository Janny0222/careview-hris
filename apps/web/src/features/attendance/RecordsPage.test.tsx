import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { EMP_A, LOG_1, makeDetail, RECORD_LOCKED, RECORD_OK, RECORD_REVIEW } from './fixtures';

preloadPages(() => import('@/features/attendance/RecordsPage'));

interface Calls {
  recordQueries: URLSearchParams[];
  voided?: Record<string, unknown>;
  manual?: Record<string, unknown>;
  resolved?: Record<string, unknown>;
}

function mockApi(
  opts: { voidResponse?: Response; manualResponse?: Response; detailLocked?: boolean } = {},
) {
  const calls: Calls = { recordQueries: [] };
  server.use(
    http.get('/api/v1/employees', () =>
      HttpResponse.json({ data: [], meta: { page: 1, pageSize: 10, total: 0 } }),
    ),
    http.get('/api/v1/org/branches', () =>
      HttpResponse.json({
        data: [{ id: 'br-1', code: 'CEB', name: 'Cebu', archivedAt: null, version: 1 }],
      }),
    ),
    http.get('/api/v1/org/departments', () =>
      HttpResponse.json({
        data: [{ id: 'dp-1', code: 'OPS', name: 'Operations', archivedAt: null, version: 1 }],
      }),
    ),
    http.get('/api/v1/attendance/records', ({ request }) => {
      calls.recordQueries.push(new URL(request.url).searchParams);
      return HttpResponse.json({
        data: [RECORD_OK, RECORD_REVIEW, RECORD_LOCKED],
        meta: { page: 1, pageSize: 50, total: 3 },
      });
    }),
    http.get('/api/v1/attendance/records/:employeeId/:workDate', () =>
      HttpResponse.json(makeDetail(opts.detailLocked ? RECORD_LOCKED : RECORD_OK)),
    ),
    http.post('/api/v1/attendance/log-voids', async ({ request }) => {
      calls.voided = (await request.json()) as Record<string, unknown>;
      return (
        opts.voidResponse ??
        HttpResponse.json({ void: {}, workDate: '2026-12-03' }, { status: 201 })
      );
    }),
    http.post('/api/v1/attendance/manual-logs', async ({ request }) => {
      calls.manual = (await request.json()) as Record<string, unknown>;
      return opts.manualResponse ?? HttpResponse.json({ logs: [] }, { status: 201 });
    }),
    http.post('/api/v1/attendance/resolutions', async ({ request }) => {
      calls.resolved = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ resolution: { id: 'r1' } }, { status: 201 });
    }),
  );
  return calls;
}

async function renderPage(overrides?: Parameters<typeof makeMe>[1]) {
  renderRoutes(routes, {
    me: makeMe(['SUPER_ADMIN'], overrides),
    initialEntries: ['/attendance/records'],
  });
  await screen.findByRole('row', { name: /Cruz, Ben/ });
}

async function openDrawer(
  user: ReturnType<typeof userEvent.setup>,
  name = /Open Reyes, Ana Dec 3/,
) {
  await user.click(screen.getAllByRole('button', { name })[0]!);
  return screen.findByRole('dialog', { name: 'Reyes, Ana' });
}

describe('RecordsPage', () => {
  it('lists dense rows with 24-hour times, status badges and flag chips', async () => {
    mockApi();
    await renderPage();
    const row = screen.getByRole('row', { name: /Reyes, Ana.*Dec 3, 2026/ });
    expect(row).toHaveClass('h-9');
    expect(within(row).getByText('09:00-18:00')).toBeInTheDocument();
    expect(within(row).getByText('09:12')).toBeInTheDocument();
    expect(within(row).getByText('18:05')).toBeInTheDocument();
    expect(within(row).getByText('7:53')).toBeInTheDocument();
    expect(within(row).getByText('OK')).toBeInTheDocument();
    expect(within(row).getByText('Late')).toBeInTheDocument();
    const review = screen.getByRole('row', { name: /Cruz, Ben/ });
    expect(within(review).getByText('Needs review')).toBeInTheDocument();
    expect(within(review).getByText('Missing punch')).toBeInTheDocument();
  });

  it('marks records on an approved period as locked', async () => {
    mockApi();
    await renderPage();
    const rows = screen.getAllByRole('row', { name: /Reyes, Ana/ });
    const locked = rows.find((r) => within(r).queryByText('Nov 20, 2026'));
    expect(locked).toBeDefined();
    expect(within(locked!).getByText('Locked period')).toBeInTheDocument();
  });

  it('filters by branch, department, status, flag and dates', async () => {
    const calls = mockApi();
    await renderPage();
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Cebu' });
    await user.selectOptions(screen.getByLabelText('Branch'), 'br-1');
    await user.selectOptions(screen.getByLabelText('Department'), 'dp-1');
    await user.selectOptions(screen.getByLabelText('Status'), 'PENDING_REVIEW');
    await user.selectOptions(screen.getByLabelText('Flag'), 'LATE');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-15' } });
    await waitFor(() => {
      const last = calls.recordQueries.at(-1)!;
      expect(Object.fromEntries(last)).toMatchObject({
        branchId: 'br-1',
        departmentId: 'dp-1',
        status: 'PENDING_REVIEW',
        flag: 'LATE',
        from: '2026-12-01',
        to: '2026-12-15',
      });
    });
  });

  it('rejects a range longer than 62 days before asking the API', async () => {
    mockApi();
    await renderPage();
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-31' } });
    expect(await screen.findByText(/cannot be longer than 62 days/)).toBeVisible();
  });
});

describe('RecordDrawer', () => {
  it('shows the shift, the logs used and ignored with reasons, and the history', async () => {
    mockApi();
    await renderPage();
    const user = userEvent.setup();
    const drawer = await openDrawer(user);
    await within(drawer).findByText(/DAY: 09:00 to 18:00/);
    const used = within(drawer).getByRole('table', { name: 'Logs used' });
    expect(within(used).getByText('09:12')).toBeInTheDocument();
    expect(within(used).getByText('18:05')).toBeInTheDocument();
    expect(within(used).getByText('Import (DEV-1)')).toBeInTheDocument();
    const ignored = within(drawer).getByRole('table', { name: 'Logs not used' });
    expect(within(ignored).getByText('Duplicate scan')).toBeInTheDocument();
    expect(within(ignored).getByText('Voided: Scanned by the wrong employee')).toBeInTheDocument();
    expect(within(drawer).getByText(/Forgot to scan out/)).toBeInTheDocument();
    expect(within(drawer).queryByText('Locked period')).not.toBeInTheDocument();
  });

  it('is read-only on an approved period, with a Locked period badge', async () => {
    mockApi({ detailLocked: true });
    await renderPage();
    const user = userEvent.setup();
    const drawer = await openDrawer(user);
    expect(await within(drawer).findByText('Locked period')).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: 'Manual entry' })).toBeDisabled();
    expect(within(drawer).getByRole('button', { name: 'Resolve day' })).toBeDisabled();
    expect(within(drawer).getByRole('button', { name: /^Void IN log/ })).toBeDisabled();
  });

  it('hides the actions without attendance:manage', async () => {
    mockApi();
    await renderPage({ permissions: ['attendance:read:all'] });
    const user = userEvent.setup();
    const drawer = await openDrawer(user);
    await within(drawer).findByText(/DAY: 09:00 to 18:00/);
    expect(within(drawer).queryByRole('button', { name: 'Manual entry' })).not.toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: /^Void/ })).not.toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: 'Resolve day' })).not.toBeInTheDocument();
  });

  describe('voiding a log', () => {
    async function openVoid() {
      const user = userEvent.setup();
      const drawer = await openDrawer(user);
      await user.click(await within(drawer).findByRole('button', { name: 'Void IN log at 09:12' }));
      return { user, dialog: await screen.findByRole('dialog', { name: 'Void log' }) };
    }

    it('needs a reason of at least 10 characters', async () => {
      const calls = mockApi();
      await renderPage();
      const { user, dialog } = await openVoid();
      await user.type(within(dialog).getByLabelText('Reason'), 'short');
      await user.click(within(dialog).getByRole('button', { name: 'Void log' }));
      expect(
        await within(dialog).findByText(/Give a reason of at least 10 characters/),
      ).toBeVisible();
      expect(calls.voided).toBeUndefined();
    });

    it('refuses the reserved "superseded by batch" prefix without calling the API', async () => {
      const calls = mockApi();
      await renderPage();
      const { user, dialog } = await openVoid();
      await user.type(
        within(dialog).getByLabelText('Reason'),
        'Superseded by batch 12 of the file',
      );
      await user.click(within(dialog).getByRole('button', { name: 'Void log' }));
      expect(await within(dialog).findByText(/reserved for imports/)).toBeVisible();
      expect(calls.voided).toBeUndefined();
    });

    it('maps the server rejection of the reserved prefix onto the reason field', async () => {
      mockApi({
        voidResponse: HttpResponse.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Invalid request',
              details: [
                {
                  path: ['reason'],
                  message: 'A void reason may not start with "superseded by batch"',
                },
              ],
            },
          },
          { status: 400 },
        ),
      });
      await renderPage();
      const { user, dialog } = await openVoid();
      await user.type(within(dialog).getByLabelText('Reason'), 'Wrong person scanned');
      await user.click(within(dialog).getByRole('button', { name: 'Void log' }));
      expect(await within(dialog).findByText(/may not start with/)).toBeVisible();
    });

    it('voids with a valid reason', async () => {
      const calls = mockApi();
      await renderPage();
      const { user, dialog } = await openVoid();
      await user.type(within(dialog).getByLabelText('Reason'), 'Scanned by the wrong employee');
      await user.click(within(dialog).getByRole('button', { name: 'Void log' }));
      await screen.findByText('Log voided');
      expect(calls.voided).toEqual({ logId: LOG_1, reason: 'Scanned by the wrong employee' });
    });

    it.each([
      ['LOG_ALREADY_VOIDED', 'The log is already voided'],
      ['PERIOD_LOCKED', 'That date is in an approved payroll period'],
    ])('shows %s as a form error', async (code, message) => {
      mockApi({
        voidResponse: HttpResponse.json({ error: { code, message } }, { status: 409 }),
      });
      await renderPage();
      const { user, dialog } = await openVoid();
      await user.type(within(dialog).getByLabelText('Reason'), 'Scanned by the wrong employee');
      await user.click(within(dialog).getByRole('button', { name: 'Void log' }));
      expect(await within(dialog).findByText(message)).toBeVisible();
    });
  });

  describe('manual entry', () => {
    async function openManual() {
      const user = userEvent.setup();
      const drawer = await openDrawer(user);
      await user.click(await within(drawer).findByRole('button', { name: 'Manual entry' }));
      return { user, dialog: await screen.findByRole('dialog', { name: 'Manual entry' }) };
    }

    it('adds logs for the record day in Manila time', async () => {
      const calls = mockApi();
      await renderPage();
      const { user, dialog } = await openManual();
      expect(within(dialog).getByText(/Reyes, Ana \(0101\)/)).toBeInTheDocument();
      expect(within(dialog).getByLabelText('Work date')).toHaveValue('2026-12-03');
      fireEvent.change(within(dialog).getByLabelText('Time 1'), { target: { value: '08:55' } });
      await user.click(within(dialog).getByRole('button', { name: 'Add log' }));
      fireEvent.change(within(dialog).getByLabelText('Time 2'), { target: { value: '00:10' } });
      await user.click(within(dialog).getByLabelText('Next day 2'));
      await user.type(within(dialog).getByLabelText('Reason'), 'Device was offline all day');
      await user.click(within(dialog).getByRole('button', { name: 'Save entry' }));
      await screen.findByText('Manual entry saved');
      expect(calls.manual).toEqual({
        employeeId: EMP_A,
        workDate: '2026-12-03',
        logs: [
          { at: '2026-12-03T08:55:00', type: 'IN' },
          { at: '2026-12-04T00:10:00', type: 'OUT' },
        ],
        reason: 'Device was offline all day',
      });
    });

    it('checks the times and the reason before calling the API', async () => {
      const calls = mockApi();
      await renderPage();
      const { user, dialog } = await openManual();
      await user.type(within(dialog).getByLabelText('Reason'), 'short');
      await user.click(within(dialog).getByRole('button', { name: 'Save entry' }));
      expect(await within(dialog).findByText('Enter a time.')).toBeVisible();
      expect(within(dialog).getByText(/Give a reason of at least 10 characters/)).toBeVisible();
      expect(calls.manual).toBeUndefined();
    });

    it('shows LOG_EXISTS next to the logs', async () => {
      mockApi({
        manualResponse: HttpResponse.json(
          { error: { code: 'LOG_EXISTS', message: 'A log already exists at 08:55' } },
          { status: 409 },
        ),
      });
      await renderPage();
      const { user, dialog } = await openManual();
      fireEvent.change(within(dialog).getByLabelText('Time 1'), { target: { value: '08:55' } });
      await user.type(within(dialog).getByLabelText('Reason'), 'Device was offline all day');
      await user.click(within(dialog).getByRole('button', { name: 'Save entry' }));
      expect(await within(dialog).findByText('A log already exists at 08:55')).toBeVisible();
    });

    it('shows PERIOD_LOCKED at the work date', async () => {
      mockApi({
        manualResponse: HttpResponse.json(
          { error: { code: 'PERIOD_LOCKED', message: 'The date is in an approved period' } },
          { status: 409 },
        ),
      });
      await renderPage();
      const { user, dialog } = await openManual();
      fireEvent.change(within(dialog).getByLabelText('Time 1'), { target: { value: '08:55' } });
      await user.type(within(dialog).getByLabelText('Reason'), 'Device was offline all day');
      await user.click(within(dialog).getByRole('button', { name: 'Save entry' }));
      expect(await within(dialog).findByText('The date is in an approved period')).toBeVisible();
    });
  });

  it('resolves the day from the drawer', async () => {
    const calls = mockApi();
    await renderPage();
    const user = userEvent.setup();
    const drawer = await openDrawer(user);
    await user.click(await within(drawer).findByRole('button', { name: 'Resolve day' }));
    const dialog = await screen.findByRole('dialog', { name: 'Resolve day' });
    await user.type(within(dialog).getByLabelText('Reason'), 'Accepted after talking to the lead');
    await user.click(within(dialog).getByRole('button', { name: 'Resolve day' }));
    await screen.findByText('Day resolved');
    expect(calls.resolved).toEqual({
      employeeId: EMP_A,
      workDate: '2026-12-03',
      kind: 'ACCEPT_AS_IS',
      reason: 'Accepted after talking to the lead',
    });
  });
});
