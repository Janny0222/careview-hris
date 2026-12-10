import { DEFAULT_ROLE_PERMISSIONS, type RoleCode } from '@careview/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { DOCUMENT, EMPLOYEE, ROW } from './fixtures';

preloadPages(() => import('@/features/employees/EmployeesPage'));

const FULL_SSS = '0123456789';

function mockRecord() {
  const calls: { reveal?: unknown; status?: unknown; salary?: unknown } = {};
  server.use(
    http.get('/api/v1/employees', () =>
      HttpResponse.json({ data: [ROW], meta: { page: 1, pageSize: 1, total: 1 } }),
    ),
    http.get(`/api/v1/employees/${ROW.id}`, () => HttpResponse.json({ employee: EMPLOYEE })),
    http.get(`/api/v1/employees/${ROW.id}/salary-history`, () =>
      HttpResponse.json({
        data: [
          {
            id: 's1',
            validFrom: '2024-03-04',
            validTo: null,
            salaryType: 'MONTHLY',
            baseRate: '45000.00',
            isMinimumWageEarner: false,
            reason: null,
            source: 'MANUAL',
          },
        ],
      }),
    ),
    http.get(`/api/v1/employees/${ROW.id}/history`, () => HttpResponse.json({ data: [] })),
    http.get(`/api/v1/employees/${ROW.id}/documents`, () =>
      HttpResponse.json({ data: [{ ...DOCUMENT, scanStatus: 'PENDING' }] }),
    ),
    http.post(`/api/v1/employees/${ROW.id}/reveal`, async ({ request }) => {
      calls.reveal = await request.json();
      return HttpResponse.json({ value: FULL_SSS });
    }),
  );
  return calls;
}

async function renderRecord(role: RoleCode, tab: string, me = makeMe([role])) {
  const view = renderRoutes(routes, {
    me,
    initialEntries: [`/employees/0007?tab=${tab}`],
  });
  await screen.findByRole('heading', { name: 'Maria Lopez Santos' });
  return view;
}

describe('EmployeeDrawer', () => {
  it('opens the tab named in ?tab=', async () => {
    mockRecord();
    await renderRecord('PAYROLL_OFFICER', 'compensation');

    expect(screen.getByRole('tab', { name: 'Compensation' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await screen.findByText('₱45,000.00', { selector: 'td' })).toBeInTheDocument();
    expect(screen.getByText('•••• 9876')).toBeInTheDocument();
  });

  it('hides Compensation and Reveal without employee:read:sensitive', async () => {
    mockRecord();
    const me = makeMe(['SUPER_ADMIN'], {
      permissions: DEFAULT_ROLE_PERMISSIONS.SUPER_ADMIN.filter(
        (p) => p !== 'employee:read:sensitive',
      ),
    });
    await renderRecord('SUPER_ADMIN', 'gov-ids', me);

    expect(screen.queryByRole('tab', { name: 'Compensation' })).not.toBeInTheDocument();
    expect(screen.getByText('•••• 1234')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reveal/i })).not.toBeInTheDocument();
  });

  it('shows the error when a reveal is refused', async () => {
    mockRecord();
    server.use(
      http.post(`/api/v1/employees/${ROW.id}/reveal`, () =>
        HttpResponse.json(
          { error: { code: 'FORBIDDEN', message: 'You do not have permission to do this' } },
          { status: 403 },
        ),
      ),
    );
    await renderRecord('SUPER_ADMIN', 'gov-ids');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Reveal SSS number' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reveal SSS number' });
    await user.type(within(dialog).getByLabelText(/Reason/), 'Verifying a benefit claim');
    await user.click(within(dialog).getByRole('button', { name: 'Reveal' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'You do not have permission to do this',
    );
    expect(screen.queryByText(FULL_SSS)).not.toBeInTheDocument();
  });

  it('reveals a government ID only with a reason, and never caches it', async () => {
    const calls = mockRecord();
    const { queryClient } = await renderRecord('SUPER_ADMIN', 'gov-ids');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Reveal SSS number' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reveal SSS number' });
    const submit = within(dialog).getByRole('button', { name: 'Reveal' });
    expect(submit).toBeDisabled();

    await user.type(within(dialog).getByLabelText(/Reason/), 'too short');
    expect(submit).toBeDisabled();
    await user.clear(within(dialog).getByLabelText(/Reason/));
    await user.type(within(dialog).getByLabelText(/Reason/), 'Verifying a benefit claim');
    expect(submit).toBeEnabled();
    await user.click(submit);

    expect(await within(dialog).findByText(FULL_SSS)).toBeInTheDocument();
    expect(calls.reveal).toEqual({ field: 'sss', reason: 'Verifying a benefit claim' });

    // Nothing sensitive in any query or mutation cache.
    const cached = JSON.stringify([
      ...queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
      ...queryClient
        .getMutationCache()
        .getAll()
        .map((m) => [m.state.data, m.state.variables]),
    ]);
    expect(cached).not.toContain(FULL_SSS);

    await user.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => expect(screen.queryByText(FULL_SSS)).not.toBeInTheDocument());
  });

  it('shows a pending document as scanning with no download link', async () => {
    mockRecord();
    await renderRecord('SUPER_ADMIN', 'documents');

    expect(await screen.findByText('Scanning…')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /download/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download Employment contract' })).toBeDisabled();
  });

  it('offers a download link once the file is clean', async () => {
    mockRecord();
    server.use(
      http.get(`/api/v1/employees/${ROW.id}/documents`, () =>
        HttpResponse.json({ data: [DOCUMENT] }),
      ),
    );
    await renderRecord('SUPER_ADMIN', 'documents');

    const link = await screen.findByRole('link', { name: 'Download Employment contract' });
    expect(link).toHaveAttribute(
      'href',
      `/api/v1/employees/${ROW.id}/documents/${DOCUMENT.id}/download`,
    );
  });

  it('downloads a document through the API client, refreshing an expired session', async () => {
    mockRecord();
    let refreshed = false;
    server.use(
      http.get(`/api/v1/employees/${ROW.id}/documents`, () =>
        HttpResponse.json({ data: [DOCUMENT] }),
      ),
      http.post('/api/v1/auth/refresh', () => {
        refreshed = true;
        return HttpResponse.json({ ok: true });
      }),
      http.get(`/api/v1/employees/${ROW.id}/documents/${DOCUMENT.id}/download`, () =>
        refreshed
          ? new HttpResponse('pdf-bytes', { headers: { 'Content-Type': 'application/pdf' } })
          : HttpResponse.json(
              { error: { code: 'UNAUTHENTICATED', message: 'Session expired' } },
              { status: 401 },
            ),
      ),
    );
    const created: Blob[] = [];
    URL.createObjectURL = (b: Blob | MediaSource) => {
      created.push(b as Blob);
      return 'blob:test';
    };
    URL.revokeObjectURL = () => undefined;
    // jsdom cannot navigate to the blob URL the hidden anchor points at.
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    await renderRecord('SUPER_ADMIN', 'documents');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('link', { name: 'Download Employment contract' }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(save).toHaveBeenCalledOnce();
    save.mockRestore();
    expect(refreshed).toBe(true);
    // The file, not the 401 error JSON, was saved.
    expect(await created[0]!.text()).toBe('pdf-bytes');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says plainly when a status change starts before the latest one', async () => {
    const calls = mockRecord();
    server.use(
      http.post(`/api/v1/employees/${ROW.id}/status`, async ({ request }) => {
        calls.status = await request.json();
        return HttpResponse.json(
          {
            error: {
              code: 'EFFECTIVE_DATE_CONFLICT',
              message: 'A change can only start on or after the latest effective date',
            },
          },
          { status: 409 },
        );
      }),
    );
    await renderRecord('SUPER_ADMIN', 'employment');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Change status' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change status' });
    await user.selectOptions(within(dialog).getByLabelText('Status'), 'On leave');
    await user.click(within(dialog).getByRole('button', { name: 'Save status' }));
    // The reason is required (10+ characters) before anything is sent.
    expect(await within(dialog).findByText(/at least 10 characters/)).toBeInTheDocument();
    expect(calls.status).toBeUndefined();

    await user.type(within(dialog).getByLabelText(/Reason/), 'Approved medical leave');
    await user.click(within(dialog).getByRole('button', { name: 'Save status' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      /earlier than the latest change on record/,
    );
    expect(calls.status).toMatchObject({ status: 'ON_LEAVE', reason: 'Approved medical leave' });
  });

  it('sends a salary change with the rate as typed text', async () => {
    const calls = mockRecord();
    server.use(
      http.post(`/api/v1/employees/${ROW.id}/salary`, async ({ request }) => {
        calls.salary = await request.json();
        return HttpResponse.json({ employee: EMPLOYEE, kind: 'inserted' });
      }),
    );
    await renderRecord('SUPER_ADMIN', 'compensation');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Change salary' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change salary' });
    const rate = within(dialog).getByLabelText('Base rate (PHP)');
    await user.clear(rate);
    await user.type(rate, '52000.50');
    await user.type(within(dialog).getByLabelText(/Reason/), 'Annual adjustment');
    await user.click(within(dialog).getByRole('button', { name: 'Save salary' }));

    await waitFor(() =>
      expect(calls.salary).toMatchObject({
        baseRate: '52000.50',
        salaryType: 'MONTHLY',
        reason: 'Annual adjustment',
      }),
    );
  });
});
