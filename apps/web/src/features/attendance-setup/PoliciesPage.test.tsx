import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { DRAFT_POLICY, POLICY } from './fixtures';

preloadPages(() => import('@/features/attendance-setup/PoliciesPage'));

interface Calls {
  create?: Record<string, unknown>;
  update?: Record<string, unknown>;
  activate?: Record<string, unknown>;
}

function mockPolicies(opts: { createError?: Response; activateError?: Response } = {}): Calls {
  const calls: Calls = {};
  server.use(
    http.get('/api/v1/attendance-policies', () =>
      HttpResponse.json({ data: [DRAFT_POLICY, POLICY] }),
    ),
    http.post('/api/v1/attendance-policies', async ({ request }) => {
      calls.create = (await request.json()) as Record<string, unknown>;
      if (opts.createError) return opts.createError;
      return HttpResponse.json({ record: DRAFT_POLICY }, { status: 201 });
    }),
    http.patch(`/api/v1/attendance-policies/${DRAFT_POLICY.id}`, async ({ request }) => {
      calls.update = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ record: DRAFT_POLICY });
    }),
    http.post(`/api/v1/attendance-policies/${DRAFT_POLICY.id}/activate`, async ({ request }) => {
      calls.activate = (await request.json()) as Record<string, unknown>;
      if (opts.activateError) return opts.activateError;
      return HttpResponse.json({ record: { ...DRAFT_POLICY, active: true } });
    }),
  );
  return calls;
}

const apiError = (status: number, code: string, message: string) =>
  HttpResponse.json({ error: { code, message } }, { status });

async function renderPage(perms?: Parameters<typeof makeMe>[1]) {
  renderRoutes(routes, {
    me: makeMe(['SUPER_ADMIN'], perms),
    initialEntries: ['/hr/attendance-policies'],
  });
  await screen.findByText('Stricter grace');
}

describe('PoliciesPage', () => {
  it('lists versions with their status and validity', async () => {
    mockPolicies();
    await renderPage();
    const active = screen.getByRole('row', { name: /Standard policy/ });
    expect(within(active).getByText('Active')).toBeInTheDocument();
    expect(within(active).getByText('Jan 1, 2000')).toBeInTheDocument();
    expect(within(active).getByText('Open-ended')).toBeInTheDocument();
    const draft = screen.getByRole('row', { name: /Stricter grace/ });
    expect(within(draft).getByText('Draft')).toBeInTheDocument();
    // Only a version that is not active can be edited or activated.
    expect(within(active).queryByRole('button', { name: /Edit|Activate/ })).not.toBeInTheDocument();
  });

  it('is read-only without attendance_policy:manage', async () => {
    mockPolicies();
    await renderPage({ permissions: ['attendance_policy:read'] });
    expect(screen.queryByRole('button', { name: 'New version' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Activate/ })).not.toBeInTheDocument();
  });

  it('starts a new version from the latest values', async () => {
    const calls = mockPolicies();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New version' }));
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByLabelText('Grace minutes')).toHaveValue(5);
    await user.type(within(dialog).getByLabelText('Label'), 'Year 2027');
    fireEvent.change(within(dialog).getByLabelText('Valid from'), {
      target: { value: '2027-02-01' },
    });
    fireEvent.change(within(dialog).getByLabelText('Grace minutes'), { target: { value: '15' } });
    await user.selectOptions(within(dialog).getByLabelText('Late rounding'), 'BLOCK');
    await user.selectOptions(within(dialog).getByLabelText('Late rounding block (minutes)'), '30');
    await user.selectOptions(within(dialog).getByLabelText('Late rounding direction'), 'DOWN');
    await user.click(within(dialog).getByRole('button', { name: 'Save draft' }));

    await screen.findByText('Policy version saved as a draft');
    expect(calls.create).toEqual({
      label: 'Year 2027',
      validFrom: '2027-02-01',
      graceMinutes: 15,
      lateMode: 'BEYOND_GRACE',
      lateRounding: { mode: 'BLOCK', minutes: 30, direction: 'DOWN' },
      undertimeRounding: { mode: 'BLOCK', minutes: 15, direction: 'UP' },
      duplicateScanSeconds: 60,
      minOtMinutes: 30,
      attributionToleranceMinutes: 120,
      otTailMinutes: 480,
      ndStart: '22:00',
      ndEnd: '06:00',
      normalDayMinutes: 480,
    });
  });

  it('rejects equal night-differential start and end on the end field', async () => {
    const calls = mockPolicies();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New version' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Label'), 'Bad nd');
    fireEvent.change(within(dialog).getByLabelText('Valid from'), {
      target: { value: '2027-02-01' },
    });
    fireEvent.change(within(dialog).getByLabelText('Night differential ends'), {
      target: { value: '22:00' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Save draft' }));

    expect(await within(dialog).findByText('ndStart and ndEnd must differ')).toBeVisible();
    expect(within(dialog).getByLabelText('Night differential ends')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(calls.create).toBeUndefined();
  });

  it('maps a server nd validation error to the end field', async () => {
    mockPolicies({
      createError: apiError(400, 'VALIDATION_FAILED', 'ndStart and ndEnd must differ'),
    });
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New version' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Label'), 'Server says no');
    fireEvent.change(within(dialog).getByLabelText('Valid from'), {
      target: { value: '2027-02-01' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Save draft' }));

    expect(await within(dialog).findByText('ndStart and ndEnd must differ')).toBeVisible();
    expect(within(dialog).getByLabelText('Night differential ends')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });

  it('edits a draft with its row version', async () => {
    const calls = mockPolicies();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit version 2' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Grace minutes'), { target: { value: '8' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await screen.findByText('Policy version saved');
    expect(calls.update).toEqual({ graceMinutes: 8, rowVersion: 4 });
  });

  it('activates only after a confirmation', async () => {
    const calls = mockPolicies();
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Activate version 2' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('Activate version 2');
    expect(dialog).toHaveTextContent('Jan 1, 2027');
    expect(calls.activate).toBeUndefined();

    await user.click(within(dialog).getByRole('button', { name: 'Activate policy' }));
    await screen.findByText('Policy version 2 is active');
    expect(calls.activate).toEqual({ rowVersion: 4 });
  });

  it('shows NO_ACTIVE_POLICY in the confirm dialog and keeps it open', async () => {
    mockPolicies({
      activateError: apiError(
        422,
        'NO_ACTIVE_POLICY',
        'No active attendance policy covers 2026-12-31',
      ),
    });
    await renderPage();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Activate version 2' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Activate policy' }));
    expect(
      await within(dialog).findByText('No active attendance policy covers 2026-12-31'),
    ).toBeVisible();
  });
});
