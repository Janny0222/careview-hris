import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '@/app/router';
import { HOLIDAY } from '@/features/attendance-setup/fixtures';
import { CORRECTION_ID, makeCorrection } from '@/features/attendance/corrections-fixtures';
import type { CorrectionRequest } from '@/features/attendance/corrections-api';
import { makeRecord, SHIFT } from '@/features/attendance/fixtures';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';

preloadPages(() => import('@/features/me/MyAttendancePage'));

// Today is Dec 18, 2026 in Manila for every test (only Date is faked; timers stay real).
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-18T04:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

const LATE_DAY = makeRecord(); // Dec 3: in 09:12, out 18:05, late, open period
const LOCKED_DAY = makeRecord({
  id: '0190a0b0-0000-7000-8000-000000000f09',
  workDate: '2026-12-01',
  firstIn: '2026-12-01T08:58:00+08:00',
  lastOut: '2026-12-01T18:01:00+08:00',
  flags: ['PRESENT'],
  lateMin: 0,
  approved: true,
});

interface Posted {
  fields: Record<string, string>;
  proofName?: string;
}

/**
 * The text fields and the file name of a multipart body. (undici's `formData()` rejects the
 * jsdom `File` the browser-side FormData holds, so the raw body is read instead.)
 */
function parseMultipart(body: string): { fields: Record<string, string>; proofName?: string } {
  const fields: Record<string, string> = {};
  let proofName: string | undefined;
  for (const part of body.split(/\r\n--[^\r\n]+|^--[^\r\n]+/m)) {
    const head =
      /Content-Disposition: form-data; name="([^"]+)"(?:; filename="([^"]*)")?\r\n(?:Content-Type:[^\r\n]*\r\n)?\r\n([\s\S]*)/.exec(
        part,
      );
    if (!head) continue;
    if (head[2] !== undefined) proofName = head[2];
    else fields[head[1]!] = (head[3] ?? '').replace(/\r\n$/, '');
  }
  return { fields, ...(proofName ? { proofName } : {}) };
}

function weekday(date: string) {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

function mockApi(
  opts: {
    corrections?: CorrectionRequest[];
    createResponse?: () => Response;
    cancelResponse?: () => Response;
    notLinked?: boolean;
  } = {},
) {
  const calls: { created?: Posted; cancelled?: string; recordQueries: URLSearchParams[] } = {
    recordQueries: [],
  };
  const unlinked = () =>
    HttpResponse.json(
      { error: { code: 'NOT_FOUND', message: 'No employee record' } },
      { status: 404 },
    );
  server.use(
    http.get('/api/v1/me/attendance', ({ request }) => {
      calls.recordQueries.push(new URL(request.url).searchParams);
      return opts.notLinked ? unlinked() : HttpResponse.json({ data: [LATE_DAY, LOCKED_DAY] });
    }),
    http.get('/api/v1/me/schedule', ({ request }) => {
      if (opts.notLinked) return unlinked();
      const url = new URL(request.url);
      const from = url.searchParams.get('from')!;
      const to = url.searchParams.get('to')!;
      const data = [];
      for (
        let d = from;
        d <= to;
        d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
      ) {
        const rest = weekday(d) === 0 || weekday(d) === 6;
        data.push({
          date: d,
          shift: { ...SHIFT, workDate: d, day: { ...SHIFT.day, isRestDay: rest } },
        });
      }
      return HttpResponse.json({ data });
    }),
    http.get('/api/v1/me/holidays', () =>
      opts.notLinked ? unlinked() : HttpResponse.json({ data: [HOLIDAY] }),
    ),
    http.get('/api/v1/me/attendance/corrections', () => {
      if (opts.notLinked) return unlinked();
      const list = opts.corrections ?? [];
      return HttpResponse.json({ data: list, meta: { page: 1, pageSize: 10, total: list.length } });
    }),
    http.post('/api/v1/me/attendance/corrections', async ({ request }) => {
      const { fields, proofName } = parseMultipart(await request.text());
      calls.created = { fields, ...(proofName ? { proofName } : {}) };
      return (
        opts.createResponse?.() ??
        HttpResponse.json({ request: makeCorrection({ status: 'PENDING' }) }, { status: 201 })
      );
    }),
    http.post('/api/v1/me/attendance/corrections/:id/cancel', ({ params }) => {
      calls.cancelled = String(params.id);
      return (
        opts.cancelResponse?.() ??
        HttpResponse.json({ request: makeCorrection({ status: 'CANCELLED' }) })
      );
    }),
  );
  return calls;
}

function failure(status: number, code: string, message: string, details?: unknown) {
  return () =>
    HttpResponse.json({ error: { code, message, ...(details ? { details } : {}) } }, { status });
}

async function renderPage(search = '?month=2026-12&day=2026-12-03', me = makeMe(['EMPLOYEE'])) {
  renderRoutes(routes, { me, initialEntries: [`/me/attendance${search}`] });
  await screen.findByRole('heading', { name: 'My attendance' });
}

const dayButton = (name: RegExp) => screen.findByRole('button', { name });

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Request correction' }));
  return screen.findByRole('dialog', { name: 'Request correction' });
}

function pdf(name = 'proof.pdf', size = 1024) {
  return new File([new Uint8Array(size)], name, { type: 'application/pdf' });
}

describe('MyAttendancePage', () => {
  it('shows the month calendar with 12-hour times, the schedule and the holiday', async () => {
    mockApi();
    await renderPage('?month=2026-12&day=2026-12-03');
    expect(await dayButton(/^Dec 3, 2026: Late, 9:12 AM to 6:05 PM/)).toBeInTheDocument();
    const day = await screen.findByRole('region', { name: 'Day details' });
    expect(within(day).getByText('9:12 AM')).toBeInTheDocument();
    expect(within(day).getByText('6:05 PM')).toBeInTheDocument();
    expect(within(day).getByText(/9:00 AM to 6:00 PM/)).toBeInTheDocument();
    expect(await dayButton(/^Dec 25, 2026: Christmas Day/)).toBeInTheDocument();
    const holidays = screen.getByRole('region', { name: 'Holidays this month' });
    expect(within(holidays).getByText('Christmas Day')).toBeInTheDocument();
  });

  it('asks only for the visible month of the employee’s own records', async () => {
    const calls = mockApi();
    await renderPage('?month=2026-12');
    await dayButton(/^Dec 3, 2026/);
    expect(Object.fromEntries(calls.recordQueries.at(-1)!)).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
  });

  it('files a correction as multipart with times, reason, note and a proof file', async () => {
    const calls = mockApi();
    await renderPage();
    const user = userEvent.setup();
    const dialog = await openDialog(user);
    // Prefilled from the day's own record.
    expect(within(dialog).getByLabelText('Date')).toHaveValue('2026-12-03');
    expect(within(dialog).getByLabelText('Log 1 time')).toHaveValue('09:12');
    expect(within(dialog).getByLabelText('Log 2 time')).toHaveValue('18:05');
    await user.clear(within(dialog).getByLabelText('Log 1 time'));
    await user.type(within(dialog).getByLabelText('Log 1 time'), '09:00');
    await user.type(within(dialog).getByLabelText('Reason'), 'I tapped in late by mistake');
    await user.type(within(dialog).getByLabelText('Note to HR (optional)'), 'See the attached log');
    await user.upload(within(dialog).getByLabelText('Proof (optional)'), pdf('device-log.pdf'));
    await user.click(within(dialog).getByRole('button', { name: 'Send request' }));

    await waitFor(() => expect(calls.created).toBeDefined());
    expect(calls.created?.fields).toMatchObject({
      workDate: '2026-12-03',
      reason: 'I tapped in late by mistake',
      note: 'See the attached log',
    });
    expect(JSON.parse(calls.created!.fields.logs!)).toEqual([
      { at: '2026-12-03T09:00:00', type: 'IN' },
      { at: '2026-12-03T18:05:00', type: 'OUT' },
    ]);
    expect(calls.created?.proofName).toBe('device-log.pdf');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Request correction' })).toBeNull(),
    );
  });

  it('sends an overnight out time on the next day', async () => {
    const calls = mockApi();
    await renderPage();
    const user = userEvent.setup();
    const dialog = await openDialog(user);
    await user.selectOptions(within(dialog).getByLabelText('Log 2 day'), 'next');
    await user.clear(within(dialog).getByLabelText('Log 2 time'));
    await user.type(within(dialog).getByLabelText('Log 2 time'), '02:00');
    await user.type(within(dialog).getByLabelText('Reason'), 'Worked the night shift');
    await user.click(within(dialog).getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(calls.created).toBeDefined());
    expect(JSON.parse(calls.created!.fields.logs!)[1]).toEqual({
      at: '2026-12-04T02:00:00',
      type: 'OUT',
    });
  });

  describe('client-side checks (nothing is sent)', () => {
    it('needs a reason of at least 10 characters', async () => {
      const calls = mockApi();
      await renderPage();
      const user = userEvent.setup();
      const dialog = await openDialog(user);
      await user.type(within(dialog).getByLabelText('Reason'), 'too short');
      await user.click(within(dialog).getByRole('button', { name: 'Send request' }));
      expect(await within(dialog).findByText(/at least 10 characters/)).toBeVisible();
      expect(calls.created).toBeUndefined();
    });

    it('needs a time on every log', async () => {
      const calls = mockApi();
      await renderPage('?month=2026-12&day=2026-12-04');
      const user = userEvent.setup();
      const dialog = await openDialog(user);
      await user.type(within(dialog).getByLabelText('Reason'), 'Forgot to tap at all today');
      await user.click(within(dialog).getByRole('button', { name: 'Send request' }));
      expect(await within(dialog).findByText('Enter a time for every log.')).toBeVisible();
      expect(calls.created).toBeUndefined();
    });

    it('rejects the same time and type listed twice', async () => {
      const calls = mockApi();
      await renderPage();
      const user = userEvent.setup();
      const dialog = await openDialog(user);
      await user.selectOptions(within(dialog).getByLabelText('Log 2 type'), 'IN');
      await user.clear(within(dialog).getByLabelText('Log 2 time'));
      await user.type(within(dialog).getByLabelText('Log 2 time'), '09:12');
      await user.type(within(dialog).getByLabelText('Reason'), 'Testing a duplicate log');
      await user.click(within(dialog).getByRole('button', { name: 'Send request' }));
      expect(await within(dialog).findByText(/listed more than once/)).toBeVisible();
      expect(calls.created).toBeUndefined();
    });

    it('refuses a proof that is not a PDF, JPG or PNG', async () => {
      const calls = mockApi();
      await renderPage();
      const user = userEvent.setup({ applyAccept: false });
      const dialog = await openDialog(user);
      await user.upload(
        within(dialog).getByLabelText('Proof (optional)'),
        new File(['x'], 'notes.docx', { type: 'application/msword' }),
      );
      await user.type(within(dialog).getByLabelText('Reason'), 'Attaching the wrong file');
      await user.click(within(dialog).getByRole('button', { name: 'Send request' }));
      expect(
        await within(dialog).findByText('The proof must be a PDF, JPG or PNG file.'),
      ).toBeVisible();
      expect(calls.created).toBeUndefined();
    });

    it('refuses a proof over 5 MB', async () => {
      const calls = mockApi();
      await renderPage();
      const user = userEvent.setup();
      const dialog = await openDialog(user);
      await user.upload(
        within(dialog).getByLabelText('Proof (optional)'),
        pdf('big.pdf', 5 * 1024 * 1024 + 1),
      );
      await user.type(within(dialog).getByLabelText('Reason'), 'Attaching a very big file');
      await user.click(within(dialog).getByRole('button', { name: 'Send request' }));
      expect(await within(dialog).findByText('The proof must be 5 MB or smaller.')).toBeVisible();
      expect(calls.created).toBeUndefined();
    });
  });

  describe('server errors', () => {
    async function submit(createResponse: () => Response) {
      mockApi({ createResponse });
      await renderPage();
      const user = userEvent.setup();
      const dialog = await openDialog(user);
      await user.type(within(dialog).getByLabelText('Reason'), 'A perfectly good reason');
      await user.click(within(dialog).getByRole('button', { name: 'Send request' }));
      return dialog;
    }

    it('CORRECTION_EXISTS: one pending request per day', async () => {
      const dialog = await submit(failure(409, 'CORRECTION_EXISTS', 'x'));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        /already have a pending request for this day/i,
      );
    });

    it('PERIOD_LOCKED: the payroll period is closed', async () => {
      const dialog = await submit(failure(409, 'PERIOD_LOCKED', 'x'));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(
        /approved payroll period/i,
      );
    });

    it('VALIDATION_FAILED on the date shows under the date field', async () => {
      const dialog = await submit(
        failure(
          400,
          'VALIDATION_FAILED',
          'The date has no attendance record and is not a scheduled workday',
          {
            field: 'workDate',
          },
        ),
      );
      expect(await within(dialog).findByText(/not a scheduled workday/)).toBeVisible();
      expect(within(dialog).getByLabelText('Date')).toHaveAttribute('aria-invalid', 'true');
    });

    it('VALIDATION_FAILED on the logs shows under the logs', async () => {
      const dialog = await submit(
        failure(400, 'VALIDATION_FAILED', 'A log time cannot be in the future', { field: 'logs' }),
      );
      expect(await within(dialog).findByText('A log time cannot be in the future')).toBeVisible();
    });

    it('FILE_REJECTED shows under the proof', async () => {
      const dialog = await submit(failure(422, 'FILE_REJECTED', 'Only PDF, PNG and JPEG files'));
      expect(await within(dialog).findByText(/Only PDF, PNG and JPEG/)).toBeVisible();
    });

    it('keeps the dialog open so nothing typed is lost', async () => {
      const dialog = await submit(failure(409, 'CORRECTION_EXISTS', 'x'));
      await within(dialog).findByRole('alert');
      expect(within(dialog).getByLabelText('Reason')).toHaveValue('A perfectly good reason');
    });
  });

  describe('which days can be corrected', () => {
    it('offers no request for a future day', async () => {
      mockApi();
      await renderPage('?month=2026-12&day=2026-12-20');
      const day = await screen.findByRole('region', { name: 'Day details' });
      expect(within(day).queryByRole('button', { name: 'Request correction' })).toBeNull();
      expect(
        within(day).getByText(/only be requested for today or an earlier day/i),
      ).toBeInTheDocument();
    });

    it('offers no request for a day on an approved payroll period', async () => {
      mockApi();
      await renderPage('?month=2026-12&day=2026-12-01');
      const day = await screen.findByRole('region', { name: 'Day details' });
      expect(within(day).queryByRole('button', { name: 'Request correction' })).toBeNull();
      expect(within(day).getByText(/approved payroll period/i)).toBeInTheDocument();
    });

    it('offers no second request while one is pending for the day', async () => {
      mockApi({ corrections: [makeCorrection()] });
      await renderPage();
      const day = await screen.findByRole('region', { name: 'Day details' });
      await within(day).findByText(/request is pending/i);
      expect(within(day).queryByRole('button', { name: 'Request correction' })).toBeNull();
    });
  });

  describe('my correction requests', () => {
    it('shows each request with its status and the reviewer note', async () => {
      mockApi({
        corrections: [
          makeCorrection({
            id: '0190a0b0-0000-7000-8000-00000000c002',
            workDate: '2026-12-02',
            status: 'REJECTED',
            reviewNote: 'The proof is for another day',
          }),
          makeCorrection({
            id: '0190a0b0-0000-7000-8000-00000000c003',
            workDate: '2026-11-28',
            status: 'APPROVED',
            reviewNote: 'Confirmed with your supervisor',
            reviewedAt: '2026-11-30T09:00:00.000+08:00',
          }),
        ],
      });
      await renderPage();
      const list = await screen.findByRole('region', { name: 'My correction requests' });
      const rejected = await within(list).findByRole('listitem', { name: /Dec 2, 2026/ });
      expect(within(rejected).getByText('Rejected')).toBeInTheDocument();
      expect(within(rejected).getByText('The proof is for another day')).toBeInTheDocument();
      // 12-hour times in the portal.
      expect(within(rejected).getByText(/9:00 AM In, 6:00 PM Out/)).toBeInTheDocument();
      const approved = within(list).getByRole('listitem', { name: /Nov 28, 2026/ });
      expect(within(approved).getByText('Approved')).toBeInTheDocument();
      expect(within(approved).getByText('Confirmed with your supervisor')).toBeInTheDocument();
    });

    it('downloads a clean proof through the own proof route, and shows scanning otherwise', async () => {
      mockApi({
        corrections: [
          makeCorrection({ status: 'APPROVED' }),
          makeCorrection({
            id: '0190a0b0-0000-7000-8000-00000000c004',
            workDate: '2026-12-02',
            status: 'PENDING',
            proof: {
              originalName: 'new.png',
              mime: 'image/png',
              sizeBytes: 5,
              scanStatus: 'PENDING',
            },
          }),
        ],
      });
      await renderPage();
      expect(await screen.findByRole('link', { name: /Download device-log.pdf/ })).toHaveAttribute(
        'href',
        `/api/v1/me/attendance/corrections/${CORRECTION_ID}/proof`,
      );
      expect(screen.getByText(/Scanning/)).toBeInTheDocument();
    });

    it('cancels a pending request after confirmation', async () => {
      const calls = mockApi({ corrections: [makeCorrection({ workDate: '2026-12-02' })] });
      await renderPage();
      const user = userEvent.setup();
      await user.click(
        await screen.findByRole('button', { name: /Cancel request for Dec 2, 2026/ }),
      );
      await user.click(await screen.findByRole('button', { name: 'Cancel request' }));
      await waitFor(() => expect(calls.cancelled).toBe(CORRECTION_ID));
    });

    it('does not offer cancel on a decided request', async () => {
      mockApi({ corrections: [makeCorrection({ status: 'APPROVED' })] });
      await renderPage();
      await screen.findByText('Approved');
      expect(screen.queryByRole('button', { name: /Cancel request for/ })).toBeNull();
    });

    it('shows INVALID_STATE when the request was decided meanwhile', async () => {
      mockApi({
        corrections: [makeCorrection({ workDate: '2026-12-02' })],
        cancelResponse: failure(409, 'INVALID_STATE', 'x'),
      });
      await renderPage();
      const user = userEvent.setup();
      await user.click(
        await screen.findByRole('button', { name: /Cancel request for Dec 2, 2026/ }),
      );
      await user.click(await screen.findByRole('button', { name: 'Cancel request' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /already been decided or cancelled/i,
      );
    });
  });

  it('explains an account that is not linked to an employee record', async () => {
    mockApi({ notLinked: true });
    renderRoutes(routes, {
      me: makeMe(['EMPLOYEE']),
      initialEntries: ['/me/attendance?month=2026-12'],
    });
    expect(
      await screen.findByText('Your account is not linked to an employee record yet.'),
    ).toBeInTheDocument();
  });

  it('is hidden from an account without self:attendance', async () => {
    mockApi();
    renderRoutes(routes, {
      me: makeMe(['EMPLOYEE'], { permissions: ['self:read'] }),
      initialEntries: ['/me/attendance'],
    });
    expect(await screen.findByText(/don.t have access/i)).toBeInTheDocument();
  });

  it('adds an Attendance tab to the portal navigation', async () => {
    mockApi();
    await renderPage();
    expect(screen.getAllByRole('link', { name: 'Attendance' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: 'Attendance' })[0]).toHaveAttribute(
      'href',
      '/me/attendance',
    );
  });
});
