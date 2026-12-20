import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { APPROVED_PERIOD, PERIOD } from '@/features/attendance-setup/fixtures';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { DISCREPANCIES, EMP_B } from './fixtures';

preloadPages(
  () => import('@/features/attendance/DiscrepanciesPage'),
  () => import('@/features/attendance-setup/PeriodsPage'),
);

const JOB_ID = '0190a0b0-0000-7000-8000-0000000000e9';
const COUNTS = DISCREPANCIES.counts;

interface Calls {
  discrepancyQueries: URLSearchParams[];
  resolve?: Record<string, unknown>;
  approve?: Record<string, unknown>;
  reopen?: Record<string, unknown>;
}

function mockApi(
  opts: {
    approveResponse?: Response;
    resolveResponse?: Response;
    reopenResponse?: Response;
    job?: Record<string, unknown>;
  } = {},
) {
  const calls: Calls = { discrepancyQueries: [] };
  server.use(
    http.get('/api/v1/payroll-periods', () =>
      HttpResponse.json({ data: [PERIOD, APPROVED_PERIOD] }),
    ),
    http.get('/api/v1/attendance/discrepancies', ({ request }) => {
      calls.discrepancyQueries.push(new URL(request.url).searchParams);
      return HttpResponse.json(DISCREPANCIES);
    }),
    http.post('/api/v1/attendance/resolutions', async ({ request }) => {
      calls.resolve = (await request.json()) as Record<string, unknown>;
      return (
        opts.resolveResponse ??
        HttpResponse.json({ resolution: { id: 'res-9' }, record: null }, { status: 201 })
      );
    }),
    http.post(`/api/v1/payroll-periods/${PERIOD.id}/approve-attendance`, async ({ request }) => {
      calls.approve = (await request.json()) as Record<string, unknown>;
      return opts.approveResponse ?? HttpResponse.json({ jobId: JOB_ID }, { status: 202 });
    }),
    http.get(`/api/v1/jobs/${JOB_ID}`, () =>
      HttpResponse.json({
        id: JOB_ID,
        queue: 'attendance-period-approve',
        status: 'COMPLETED',
        progress: 100,
        message: null,
        result: null,
        ...opts.job,
      }),
    ),
    http.post(
      `/api/v1/payroll-periods/${APPROVED_PERIOD.id}/reopen-attendance`,
      async ({ request }) => {
        calls.reopen = (await request.json()) as Record<string, unknown>;
        return opts.reopenResponse ?? HttpResponse.json({ record: APPROVED_PERIOD });
      },
    ),
  );
  return calls;
}

async function renderPage(
  overrides?: Parameters<typeof makeMe>[1],
  path = '/attendance/discrepancies',
) {
  renderRoutes(routes, { me: makeMe(['SUPER_ADMIN'], overrides), initialEntries: [path] });
  await screen.findByRole('row', { name: /Cruz, Ben/ });
}

describe('DiscrepanciesPage', () => {
  it('groups the queue by kind with counts and lists each day', async () => {
    const calls = mockApi();
    await renderPage();
    expect(screen.getByRole('button', { name: 'Needs review 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unapproved OT 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'No schedule 0' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Unmatched logs 2' })).toHaveAttribute(
      'href',
      '/attendance/unmatched',
    );
    const row = screen.getByRole('row', { name: /Cruz, Ben/ });
    expect(within(row).getByText('0102')).toBeInTheDocument();
    expect(within(row).getByText('Dec 3, 2026')).toBeInTheDocument();
    expect(within(row).getByText('Needs review')).toBeInTheDocument();
    expect(calls.discrepancyQueries[0]?.get('periodId')).toBe(PERIOD.id);
  });

  it('filters by kind', async () => {
    const calls = mockApi();
    await renderPage();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Unapproved OT 1' }));
    await waitFor(() =>
      expect(calls.discrepancyQueries.some((q) => q.get('kind') === 'OT_UNAPPROVED')).toBe(true),
    );
  });

  it('resolves a day with a kind and a reason of at least 10 characters', async () => {
    const calls = mockApi();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Resolve Cruz, Ben Dec 3, 2026' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('radio', { name: /Mark absent/ }));
    await user.type(within(dialog).getByLabelText('Reason'), 'too short');
    await user.click(within(dialog).getByRole('button', { name: 'Resolve day' }));
    expect(
      await within(dialog).findByText(/Give a reason of at least 10 characters/),
    ).toBeVisible();
    expect(calls.resolve).toBeUndefined();

    await user.type(within(dialog).getByLabelText('Reason'), ' and then some');
    await user.click(within(dialog).getByRole('button', { name: 'Resolve day' }));
    await screen.findByText('Day resolved');
    expect(calls.resolve).toEqual({
      employeeId: EMP_B,
      workDate: '2026-12-03',
      kind: 'MARK_ABSENT',
      reason: 'too short and then some',
    });
  });

  it('replaces an existing resolution', async () => {
    const calls = mockApi();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Resolve Reyes, Ana Dec 4, 2026' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/already resolved as Excused/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: /Accept unapproved OT/ }));
    await user.type(within(dialog).getByLabelText('Reason'), 'Approved by the supervisor');
    await user.click(within(dialog).getByRole('button', { name: 'Resolve day' }));
    await screen.findByText('Day resolved');
    expect(calls.resolve).toMatchObject({ kind: 'ACCEPT_UNAPPROVED_OT', replace: true });
  });

  it.each([
    ['PERIOD_LOCKED', 'That date is in an approved payroll period'],
    ['RESOLUTION_EXISTS', 'The day already has a resolution'],
    ['NOT_FOUND', 'Attendance record not found'],
  ])('shows %s as a form error and keeps the dialog open', async (code, message) => {
    mockApi({
      resolveResponse: HttpResponse.json({ error: { code, message } }, { status: 409 }),
    });
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Resolve Cruz, Ben Dec 3, 2026' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Reason'), 'Checked with the supervisor');
    await user.click(within(dialog).getByRole('button', { name: 'Resolve day' }));
    expect(await within(dialog).findByText(message)).toBeVisible();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('hides resolve and approve without the permissions', async () => {
    mockApi();
    await renderPage({ permissions: ['attendance:read:all', 'payroll_period:read'] });
    expect(screen.queryByRole('button', { name: /^Resolve / })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve attendance' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Unmatched logs/ })).not.toBeInTheDocument();
  });

  describe('approving the period', () => {
    async function openApprove() {
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Approve attendance' }));
      return { user, dialog: await screen.findByRole('dialog') };
    }

    it('approves and says how many records are locked', async () => {
      const calls = mockApi({
        job: { result: { approved: true, period: PERIOD, recordsApproved: 48, counts: COUNTS } },
      });
      await renderPage();
      const { user, dialog } = await openApprove();
      await user.click(within(dialog).getByRole('button', { name: 'Approve attendance' }));
      expect(await within(dialog).findByText('Attendance approved')).toBeVisible();
      expect(within(dialog).getByText('48 records are now locked.')).toBeVisible();
      expect(calls.approve).toEqual({ version: PERIOD.version });
    });

    it('shows the blocking counts of OPEN_DISCREPANCIES', async () => {
      mockApi({
        job: {
          result: {
            approved: false,
            code: 'OPEN_DISCREPANCIES',
            counts: { ...COUNTS, PENDING_REVIEW: 3, OT_UNAPPROVED: 0, UNMATCHED_LOG: 2 },
          },
        },
      });
      await renderPage();
      const { user, dialog } = await openApprove();
      await user.click(within(dialog).getByRole('button', { name: 'Approve attendance' }));
      expect(
        await within(dialog).findByText('Approval blocked by open discrepancies'),
      ).toBeVisible();
      expect(within(dialog).getByText('Needs review: 3')).toBeVisible();
      expect(within(dialog).getByText('Unmatched logs: 2')).toBeVisible();
      expect(within(dialog).queryByText(/Unapproved OT/)).not.toBeInTheDocument();
    });

    it('shows PROCESSING_ERRORS for days with no attendance policy', async () => {
      mockApi({
        job: {
          result: {
            approved: false,
            code: 'PROCESSING_ERRORS',
            errors: [
              {
                employeeId: EMP_B,
                code: 'NO_ACTIVE_POLICY',
                message: 'No attendance policy is in force on 2026-12-02',
              },
            ],
          },
        },
      });
      await renderPage();
      const { user, dialog } = await openApprove();
      await user.click(within(dialog).getByRole('button', { name: 'Approve attendance' }));
      expect(
        await within(dialog).findByText('Approval blocked: days without an attendance policy'),
      ).toBeVisible();
      expect(
        within(dialog).getByText(/No attendance policy is in force on 2026-12-02/),
      ).toBeVisible();
      expect(within(dialog).getByRole('link', { name: 'Attendance policies' })).toHaveAttribute(
        'href',
        '/hr/attendance-policies',
      );
    });

    it.each([
      ['VERSION_CONFLICT', /changed by someone else/],
      ['ALREADY_APPROVED', /already approved/],
    ])('explains a %s result', async (code, text) => {
      mockApi({ job: { result: { approved: false, code } } });
      await renderPage();
      const { user, dialog } = await openApprove();
      await user.click(within(dialog).getByRole('button', { name: 'Approve attendance' }));
      expect(await within(dialog).findByText(text)).toBeVisible();
    });

    it('lets the user retry when the job fails with RECORDS_CHANGING', async () => {
      mockApi({
        job: {
          status: 'FAILED',
          message: 'Attendance in the period kept changing during approval; try again',
        },
      });
      await renderPage();
      const { user, dialog } = await openApprove();
      await user.click(within(dialog).getByRole('button', { name: 'Approve attendance' }));
      expect(await within(dialog).findByText('Approval did not finish')).toBeVisible();
      expect(within(dialog).getByText(/kept changing during approval/)).toBeVisible();
      await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
      expect(
        within(dialog).getByRole('button', { name: 'Approve attendance' }),
      ).toBeInTheDocument();
    });

    it('shows a job that is still running as in progress', async () => {
      mockApi({ job: { status: 'RUNNING', progress: 40, result: null } });
      await renderPage();
      const { user, dialog } = await openApprove();
      await user.click(within(dialog).getByRole('button', { name: 'Approve attendance' }));
      expect(await within(dialog).findByText(/Approval in progress/)).toBeVisible();
      expect(within(dialog).getByRole('progressbar', { name: 'Approval progress' })).toBeVisible();
    });

    it('needs a reason to accept unmatched logs, and sends both', async () => {
      const calls = mockApi({
        job: { result: { approved: true, period: PERIOD, recordsApproved: 1, counts: COUNTS } },
      });
      await renderPage();
      const { user, dialog } = await openApprove();
      expect(within(dialog).queryByLabelText(/Reason/)).not.toBeInTheDocument();
      await user.click(
        within(dialog).getByRole('checkbox', { name: /Accept unmatched logs in this period/ }),
      );
      await user.click(within(dialog).getByRole('button', { name: 'Approve attendance' }));
      expect(
        await within(dialog).findByText(/Give a reason of at least 10 characters/),
      ).toBeVisible();
      expect(calls.approve).toBeUndefined();
      await user.type(
        within(dialog).getByLabelText('Reason for accepting unmatched logs'),
        'Contractors not in the directory',
      );
      await user.click(within(dialog).getByRole('button', { name: 'Approve attendance' }));
      await within(dialog).findByText('Attendance approved');
      expect(calls.approve).toEqual({
        version: PERIOD.version,
        acceptUnmatched: true,
        reason: 'Contractors not in the directory',
      });
    });

    it.each([
      ['INVALID_STATE', 'The period attendance is already approved'],
      ['VERSION_CONFLICT', 'Someone else changed this. Reload to see the latest.'],
    ])('shows a %s from the request as a form error', async (code, shown) => {
      mockApi({
        approveResponse: HttpResponse.json(
          { error: { code, message: 'The period attendance is already approved' } },
          { status: 409 },
        ),
      });
      await renderPage();
      const { user, dialog } = await openApprove();
      await user.click(within(dialog).getByRole('button', { name: 'Approve attendance' }));
      expect(await within(dialog).findByText(shown)).toBeVisible();
    });
  });

  describe('reopening a period', () => {
    async function openReopen() {
      const user = userEvent.setup();
      await user.selectOptions(screen.getByLabelText('Payroll period'), APPROVED_PERIOD.id);
      await user.click(await screen.findByRole('button', { name: 'Reopen attendance' }));
      return { user, dialog: await screen.findByRole('dialog') };
    }

    it('needs a reason', async () => {
      const calls = mockApi();
      await renderPage();
      const { user, dialog } = await openReopen();
      await user.click(within(dialog).getByRole('button', { name: 'Reopen attendance' }));
      expect(
        await within(dialog).findByText(/Give a reason of at least 10 characters/),
      ).toBeVisible();
      expect(calls.reopen).toBeUndefined();
      await user.type(within(dialog).getByLabelText('Reason'), 'Late DTR for a branch');
      await user.click(within(dialog).getByRole('button', { name: 'Reopen attendance' }));
      await screen.findByText('Attendance reopened');
      expect(calls.reopen).toEqual({ reason: 'Late DTR for a branch' });
    });

    it('shows an INVALID_STATE as a form error', async () => {
      mockApi({
        reopenResponse: HttpResponse.json(
          { error: { code: 'INVALID_STATE', message: 'The period attendance is not approved' } },
          { status: 409 },
        ),
      });
      await renderPage();
      const { user, dialog } = await openReopen();
      await user.type(within(dialog).getByLabelText('Reason'), 'Late DTR for a branch');
      await user.click(within(dialog).getByRole('button', { name: 'Reopen attendance' }));
      expect(
        await within(dialog).findByText('The period attendance is not approved'),
      ).toBeVisible();
    });
  });
});

describe('PeriodsPage approve and reopen', () => {
  it('offers approve on an open period and reopen on an approved one', async () => {
    mockApi();
    renderRoutes(routes, {
      me: makeMe(['SUPER_ADMIN']),
      initialEntries: ['/attendance/periods'],
    });
    const open = await screen.findByRole('row', { name: /2026-12A/ });
    expect(within(open).getByRole('button', { name: 'Approve 2026-12A' })).toBeEnabled();
    const approved = screen.getByRole('row', { name: /2026-11B/ });
    expect(within(approved).getByRole('button', { name: 'Reopen 2026-11B' })).toBeEnabled();
    await userEvent.setup().click(within(open).getByRole('button', { name: 'Approve 2026-12A' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Approve attendance for 2026-12A');
  });

  it('hides them without attendance:period:approve', async () => {
    mockApi();
    renderRoutes(routes, {
      me: makeMe(['SUPER_ADMIN'], {
        permissions: ['payroll_period:read', 'payroll_period:manage'],
      }),
      initialEntries: ['/attendance/periods'],
    });
    await screen.findByRole('row', { name: /2026-12A/ });
    expect(screen.queryByRole('button', { name: /^(Approve|Reopen) / })).not.toBeInTheDocument();
  });
});
