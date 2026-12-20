import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import {
  CORRECTION_ID,
  CORRECTION_PENDING,
  makeCorrection,
  makeCorrectionDetail,
  ME_USER_ID,
} from './corrections-fixtures';

preloadPages(() => import('@/features/attendance/CorrectionsInbox'));

interface Calls {
  lists: URLSearchParams[];
  approved?: Record<string, unknown>;
  rejected?: Record<string, unknown>;
}

function mockApi(
  opts: {
    list?: ReturnType<typeof makeCorrection>[];
    detail?: ReturnType<typeof makeCorrectionDetail>;
    approve?: () => Response;
    reject?: () => Response;
  } = {},
) {
  const calls: Calls = { lists: [] };
  const list = opts.list ?? [CORRECTION_PENDING];
  server.use(
    http.get('/api/v1/attendance/corrections', ({ request }) => {
      calls.lists.push(new URL(request.url).searchParams);
      return HttpResponse.json({
        data: list,
        meta: { page: 1, pageSize: 25, total: list.length },
      });
    }),
    http.get('/api/v1/attendance/corrections/:id', () =>
      HttpResponse.json(opts.detail ?? makeCorrectionDetail()),
    ),
    http.post('/api/v1/attendance/corrections/:id/approve', async ({ request }) => {
      calls.approved = (await request.json()) as Record<string, unknown>;
      return (
        opts.approve?.() ??
        HttpResponse.json({
          request: makeCorrection({ status: 'APPROVED' }),
          record: null,
          process: {},
        })
      );
    }),
    http.post('/api/v1/attendance/corrections/:id/reject', async ({ request }) => {
      calls.rejected = (await request.json()) as Record<string, unknown>;
      return (
        opts.reject?.() ?? HttpResponse.json({ request: makeCorrection({ status: 'REJECTED' }) })
      );
    }),
  );
  return calls;
}

function conflict(code: string, message = 'Server says no') {
  return () => HttpResponse.json({ error: { code, message } }, { status: 409 });
}

async function renderInbox(me = makeMe(['SUPER_ADMIN'])) {
  renderRoutes(routes, { me, initialEntries: ['/attendance/corrections'] });
  await screen.findByRole('row', { name: /Reyes, Ana/ });
}

async function openReview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /Review Reyes, Ana Dec 3, 2026/ }));
  return screen.findByRole('dialog', { name: 'Review correction request' });
}

describe('CorrectionsInbox', () => {
  it('lists pending requests by default with 24-hour requested times', async () => {
    const calls = mockApi();
    await renderInbox();
    expect(calls.lists[0]?.get('status')).toBe('PENDING');
    const row = screen.getByRole('row', { name: /Reyes, Ana/ });
    expect(within(row).getByText('Dec 3, 2026')).toBeInTheDocument();
    expect(within(row).getByText(/09:00 In, 18:00 Out/)).toBeInTheDocument();
    expect(within(row).getByText('Pending')).toBeInTheDocument();
  });

  it('filters by status', async () => {
    const calls = mockApi();
    await renderInbox();
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText('Status'), 'REJECTED');
    await waitFor(() => expect(calls.lists.at(-1)?.get('status')).toBe('REJECTED'));
    await user.selectOptions(screen.getByLabelText('Status'), '');
    await waitFor(() => expect(calls.lists.at(-1)?.has('status')).toBe(false));
  });

  it('shows the day as filed, the live record, the requested logs, the reason and the proof', async () => {
    mockApi();
    await renderInbox();
    const user = userEvent.setup();
    const dialog = await openReview(user);

    const filed = within(dialog).getByRole('region', { name: 'Record when filed' });
    expect(within(filed).getByText('09:12')).toBeInTheDocument();
    expect(within(filed).getByText('Missing punch')).toBeInTheDocument();
    const requested = within(dialog).getByRole('region', { name: 'Requested logs' });
    expect(within(requested).getByText('09:00')).toBeInTheDocument();
    expect(within(requested).getByText('18:00')).toBeInTheDocument();
    expect(
      within(dialog).getByText('I forgot to tap out at the end of my shift'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('The biometric device was offline')).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: /Download device-log.pdf/ })).toHaveAttribute(
      'href',
      `/api/v1/attendance/corrections/${CORRECTION_ID}/proof`,
    );
  });

  it('shows a scanning state instead of a download while the proof is not CLEAN', async () => {
    const pending = makeCorrection({
      proof: { originalName: 'scan.png', mime: 'image/png', sizeBytes: 100, scanStatus: 'PENDING' },
    });
    mockApi({ list: [pending], detail: makeCorrectionDetail(pending) });
    await renderInbox();
    const user = userEvent.setup();
    const dialog = await openReview(user);
    expect(within(dialog).getByText(/Scanning/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('link', { name: /Download/ })).not.toBeInTheDocument();
  });

  it('says the proof is not available when the scan did not pass', async () => {
    const infected = makeCorrection({
      proof: { originalName: 'bad.png', mime: 'image/png', sizeBytes: 100, scanStatus: 'INFECTED' },
    });
    mockApi({ list: [infected], detail: makeCorrectionDetail(infected) });
    await renderInbox();
    const user = userEvent.setup();
    const dialog = await openReview(user);
    expect(within(dialog).getByText(/not available/i)).toBeInTheDocument();
    expect(within(dialog).queryByRole('link', { name: /Download/ })).not.toBeInTheDocument();
  });

  it('approves with an optional note and the request version', async () => {
    const calls = mockApi();
    await renderInbox();
    const user = userEvent.setup();
    const dialog = await openReview(user);
    await user.type(within(dialog).getByLabelText('Note'), 'Checked against the device log');
    await user.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(calls.approved).toEqual({ version: 1, note: 'Checked against the device log' }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Review correction request' })).toBeNull(),
    );
  });

  it('approves without a note', async () => {
    const calls = mockApi();
    await renderInbox();
    const user = userEvent.setup();
    const dialog = await openReview(user);
    await user.click(within(dialog).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(calls.approved).toEqual({ version: 1 }));
  });

  it('requires a note to reject, then sends it with the version', async () => {
    const calls = mockApi();
    await renderInbox();
    const user = userEvent.setup();
    const dialog = await openReview(user);
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(
      await within(dialog).findByText('Tell the employee why you are rejecting it.'),
    ).toBeVisible();
    expect(calls.rejected).toBeUndefined();

    await user.type(within(dialog).getByLabelText('Note'), 'The proof does not match the date');
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() =>
      expect(calls.rejected).toEqual({ version: 1, note: 'The proof does not match the date' }),
    );
  });

  it('disables approve and reject on the reviewer’s own request and explains why', async () => {
    const own = makeCorrection({ requestedBy: ME_USER_ID });
    mockApi({ list: [own], detail: makeCorrectionDetail(own) });
    await renderInbox();
    const user = userEvent.setup();
    const dialog = await openReview(user);
    expect(within(dialog).getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Reject' })).toBeDisabled();
    expect(within(dialog).getByText(/cannot decide your own request/i)).toBeInTheDocument();
  });

  it('shows the decision and no actions for a request that is already decided', async () => {
    const decided = makeCorrection({
      status: 'REJECTED',
      reviewNote: 'Proof is for another day',
      reviewedAt: '2026-12-05T10:00:00.000+08:00',
    });
    mockApi({ list: [decided], detail: makeCorrectionDetail(decided) });
    await renderInbox();
    const user = userEvent.setup();
    const dialog = await openReview(user);
    expect(within(dialog).getByText('Proof is for another day')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
  });

  it.each([
    ['SAME_AUTHOR', /someone other than the employee/i],
    ['INVALID_STATE', /already been decided or cancelled/i],
    ['VERSION_CONFLICT', /changed by someone else/i],
    ['PERIOD_LOCKED', /approved payroll period/i],
    ['LOG_EXISTS', /voided log/i],
  ])(
    'maps a 409 %s on approve to a clear message and keeps the dialog open',
    async (code, text) => {
      mockApi({ approve: conflict(code) });
      await renderInbox();
      const user = userEvent.setup();
      const dialog = await openReview(user);
      await user.click(within(dialog).getByRole('button', { name: 'Approve' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(text);
      expect(screen.getByRole('dialog', { name: 'Review correction request' })).toBeInTheDocument();
    },
  );

  it('maps a 409 on reject too', async () => {
    mockApi({ reject: conflict('INVALID_STATE') });
    await renderInbox();
    const user = userEvent.setup();
    const dialog = await openReview(user);
    await user.type(within(dialog).getByLabelText('Note'), 'No proof');
    await user.click(within(dialog).getByRole('button', { name: 'Reject' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/already been decided/i);
  });

  it('explains an empty inbox', async () => {
    mockApi({ list: [] });
    renderRoutes(routes, {
      me: makeMe(['SUPER_ADMIN']),
      initialEntries: ['/attendance/corrections'],
    });
    expect(await screen.findByText('No correction requests')).toBeInTheDocument();
  });

  it('is hidden from a user without the approve permission', async () => {
    mockApi();
    renderRoutes(routes, {
      me: makeMe(['PAYROLL_OFFICER']),
      initialEntries: ['/attendance/corrections'],
    });
    expect(await screen.findByText(/don.t have access/i)).toBeInTheDocument();
  });
});
