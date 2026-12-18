import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { ACTIVE_RULE, DRAFT_RULE, EDITOR_ID, OTHER_ID, RULES } from './fixtures';

preloadPages(() => import('@/features/attendance-setup/PayRulesPage'));

interface Calls {
  create?: Record<string, unknown>;
  update?: Record<string, unknown>;
  activate?: Record<string, unknown>;
  retire?: Record<string, unknown>;
}

function mockRules(opts: { activateError?: Response } = {}): Calls {
  const calls: Calls = {};
  server.use(
    http.get('/api/v1/holiday-pay-rules', () =>
      HttpResponse.json({ data: [DRAFT_RULE, ACTIVE_RULE] }),
    ),
    http.post('/api/v1/holiday-pay-rules', async ({ request }) => {
      calls.create = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ record: DRAFT_RULE }, { status: 201 });
    }),
    http.patch(`/api/v1/holiday-pay-rules/${DRAFT_RULE.id}`, async ({ request }) => {
      calls.update = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ record: DRAFT_RULE });
    }),
    http.post(`/api/v1/holiday-pay-rules/${DRAFT_RULE.id}/activate`, async ({ request }) => {
      calls.activate = (await request.json()) as Record<string, unknown>;
      if (opts.activateError) return opts.activateError;
      return HttpResponse.json({ record: { ...DRAFT_RULE, status: 'ACTIVE' } });
    }),
    http.post(`/api/v1/holiday-pay-rules/${ACTIVE_RULE.id}/retire`, async ({ request }) => {
      calls.retire = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ record: { ...ACTIVE_RULE, status: 'RETIRED' } });
    }),
  );
  return calls;
}

/** `userId` is the signed-in user's id; the draft's editors are EDITOR_ID. */
async function renderPage(userId: string, perms?: Parameters<typeof makeMe>[1]) {
  renderRoutes(routes, {
    me: makeMe(['SUPER_ADMIN'], { id: userId, ...perms }),
    initialEntries: ['/hr/holiday-pay-rules'],
  });
  await screen.findByRole('heading', { name: /Version 2/ });
}

describe('PayRulesPage', () => {
  it('shows a prominent NOT VALIDATED banner on a draft only', async () => {
    mockRules();
    await renderPage(OTHER_ID);
    const draft = screen.getByRole('region', { name: 'Version 2' });
    expect(within(draft).getByRole('alert')).toHaveTextContent('NOT VALIDATED');
    const active = screen.getByRole('region', { name: 'Version 1' });
    expect(within(active).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(active).getByText('Labor Advisory TEST-2026')).toBeInTheDocument();
  });

  it('shows the multiplier grid: day types by worked, not worked, OT and ND', async () => {
    mockRules();
    await renderPage(OTHER_ID);
    const draft = screen.getByRole('region', { name: 'Version 2' });
    expect(
      within(draft)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Day type', 'Worked', 'Not worked', 'Overtime', 'Night differential']);
    const regular = within(draft).getByRole('cell', { name: 'Regular holiday' }).closest('tr')!;
    expect(
      within(regular)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['Regular holiday', '2.00', '1.00', '2.60', '1.10']);
  });

  it('disables activation for an editor of the draft and says why', async () => {
    mockRules();
    await renderPage(EDITOR_ID);
    const draft = screen.getByRole('region', { name: 'Version 2' });
    expect(within(draft).getByRole('button', { name: 'Activate version 2' })).toBeDisabled();
    expect(within(draft).getByText(/someone who did not create or edit this draft/i)).toBeVisible();
  });

  it('activates with a new source reference and the confirmation tick', async () => {
    const calls = mockRules();
    await renderPage(OTHER_ID);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Activate version 2' }));
    const dialog = await screen.findByRole('dialog');

    await user.click(within(dialog).getByRole('button', { name: 'Activate rule' }));
    expect(
      await within(dialog).findByText('Enter the source you validated against.'),
    ).toBeVisible();
    expect(calls.activate).toBeUndefined();

    await user.type(within(dialog).getByLabelText('Source reference'), 'NOT VALIDATED yet, TBD');
    await user.click(within(dialog).getByRole('button', { name: 'Activate rule' }));
    expect(
      await within(dialog).findByText('The source reference must not say NOT VALIDATED'),
    ).toBeVisible();

    await user.clear(within(dialog).getByLabelText('Source reference'));
    await user.type(
      within(dialog).getByLabelText('Source reference'),
      'Wage Order Advisory TEST-77',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Activate rule' }));
    expect(
      await within(dialog).findByText('Confirm you checked the multipliers against that source.'),
    ).toBeVisible();

    await user.click(within(dialog).getByLabelText(/I checked every multiplier/));
    await user.click(within(dialog).getByRole('button', { name: 'Activate rule' }));
    await screen.findByText('Holiday pay rule version 2 is active');
    expect(calls.activate).toEqual({
      sourceReference: 'Wage Order Advisory TEST-77',
      verifiedAgainstSource: true,
      rowVersion: 5,
    });
  });

  it('maps a SAME_AUTHOR answer to a form error', async () => {
    mockRules({
      activateError: HttpResponse.json(
        {
          error: {
            code: 'SAME_AUTHOR',
            message: 'A holiday pay rule must be activated by someone else',
          },
        },
        { status: 409 },
      ),
    });
    await renderPage(OTHER_ID);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Activate version 2' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(
      within(dialog).getByLabelText('Source reference'),
      'Wage Order Advisory TEST-77',
    );
    await user.click(within(dialog).getByLabelText(/I checked every multiplier/));
    await user.click(within(dialog).getByRole('button', { name: 'Activate rule' }));
    expect(
      await within(dialog).findByText(
        /must be activated by someone who neither created nor edited it/i,
      ),
    ).toBeVisible();
  });

  it('edits the multipliers of a draft and saves with the row version', async () => {
    const calls = mockRules();
    await renderPage(OTHER_ID);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit version 2' }));
    const dialog = await screen.findByRole('dialog');
    const cell = within(dialog).getByLabelText('Regular holiday worked');
    expect(cell).toHaveValue('2.00');
    fireEvent.change(cell, { target: { value: '2.10' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save draft' }));

    await screen.findByText('Draft saved');
    expect(calls.update).toMatchObject({ rowVersion: 5 });
    expect((calls.update as { rules: typeof RULES }).rules.REGULAR).toEqual({
      worked: '2.10',
      notWorked: '1.00',
      ot: '2.60',
      ndPremium: '1.10',
    });
  });

  it('rejects a multiplier that is not a decimal string', async () => {
    const calls = mockRules();
    await renderPage(OTHER_ID);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit version 2' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Regular holiday worked'), {
      target: { value: 'two' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Save draft' }));
    expect(await within(dialog).findByText('Use a decimal string like "1.30"')).toBeVisible();
    expect(calls.update).toBeUndefined();
  });

  it('creates a draft copied from the latest rule', async () => {
    const calls = mockRules();
    await renderPage(OTHER_ID);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'New draft' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Valid from'), {
      target: { value: '2027-06-01' },
    });
    await user.type(
      within(dialog).getByLabelText('Source reference'),
      'Copied from v2, NOT VALIDATED',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Draft created');
    expect(calls.create).toMatchObject({
      validFrom: '2027-06-01',
      sourceReference: 'Copied from v2, NOT VALIDATED',
      rules: RULES,
    });
  });

  it('retires an active rule after confirmation', async () => {
    const calls = mockRules();
    await renderPage(OTHER_ID);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Retire version 1' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Retire rule' }));
    await screen.findByText('Holiday pay rule version 1 retired');
    expect(calls.retire).toEqual({ rowVersion: 5 });
  });

  it('hides the write buttons without the manage and activate permissions', async () => {
    mockRules();
    await renderPage(OTHER_ID, { permissions: ['holiday_pay_rule:read'] });
    expect(screen.queryByRole('button', { name: 'New draft' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Edit version|Activate version|Retire/ }),
    ).not.toBeInTheDocument();
  });
});
