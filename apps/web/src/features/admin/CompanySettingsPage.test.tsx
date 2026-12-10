import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { renderRoutes } from '@/test/render';
import { server } from '@/test/server';

const company = {
  id: '0190a0b0-0000-7000-8000-0000000000c1',
  legalName: 'Sample Company Inc.',
  tradeName: null,
  address: null,
  tinLast4: '6789',
  sssEmployerNo: null,
  philhealthEmployerNo: null,
  pagibigEmployerNo: null,
  rdoCode: null,
  version: 3,
};

const FOUR_DIGITS = String.raw`^\d{4}$`;

const numberSettings = [
  { key: 'employee.numberPattern', value: '', version: 2 },
  { key: 'import.employeeNoPadLength', value: 0, version: 1 },
];

function mockNumberSettingsApi(put: Parameters<typeof http.put>[1]) {
  server.use(
    http.get('/api/v1/company', () => HttpResponse.json({ company })),
    http.get('/api/v1/settings', () => HttpResponse.json({ data: numberSettings })),
    http.put('/api/v1/settings/:key', put),
  );
}

function mockCompanyApi(put: Parameters<typeof http.put>[1]) {
  server.use(
    http.get('/api/v1/company', () => HttpResponse.json({ company })),
    http.get('/api/v1/settings', () =>
      HttpResponse.json({ data: [{ key: 'app.timezone', value: 'Asia/Manila', version: 1 }] }),
    ),
    http.put('/api/v1/company', put),
  );
}

async function renderPage() {
  renderRoutes(routes, { me: makeMe(['SUPER_ADMIN']), initialEntries: ['/hr/company'] });
  return screen.findByLabelText('Legal name');
}

describe('CompanySettingsPage', () => {
  it('shows only the last 4 TIN digits and sends only changed fields with the version', async () => {
    let body: unknown;
    mockCompanyApi(async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ company: { ...company, tradeName: 'Sample', version: 4 } });
    });
    const legalName = await renderPage();
    expect(legalName).toHaveValue('Sample Company Inc.');
    expect(screen.getByText(/Current TIN ends in 6789/)).toBeInTheDocument();
    expect(screen.getByLabelText('TIN')).toHaveValue('');

    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Trade name'), 'Sample');
    await user.click(screen.getByRole('button', { name: 'Save company profile' }));

    await screen.findByText('Company profile saved');
    expect(body).toEqual({ tradeName: 'Sample', version: 3 });
  });

  it('explains a version conflict instead of overwriting', async () => {
    mockCompanyApi(() =>
      HttpResponse.json(
        {
          error: {
            code: 'VERSION_CONFLICT',
            message: 'The company profile was changed by someone else; reload and try again',
            correlationId: 'c',
          },
        },
        { status: 409 },
      ),
    );
    await renderPage();

    const user = userEvent.setup();
    await user.type(screen.getByLabelText('RDO code'), '050');
    await user.click(screen.getByRole('button', { name: 'Save company profile' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Someone else changed this. Reload to see the latest.');
    expect(within(alert).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
  });

  it('saves the employee number pattern with its version', async () => {
    const calls: { key: string; body: unknown }[] = [];
    mockNumberSettingsApi(async ({ request, params }) => {
      const body = await request.json();
      calls.push({ key: String(params.key), body });
      return HttpResponse.json({
        setting: { key: params.key, value: (body as { value: unknown }).value, version: 3 },
      });
    });
    await renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByLabelText('Employee number pattern'));
    await user.paste(FOUR_DIGITS);
    await user.click(screen.getByRole('button', { name: 'Save employee number settings' }));

    await screen.findByText('Employee number settings saved');
    expect(calls).toEqual([
      { key: 'employee.numberPattern', body: { value: FOUR_DIGITS, version: 2 } },
    ]);
  });

  it('shows the server message when the pattern is rejected', async () => {
    mockNumberSettingsApi(() =>
      HttpResponse.json(
        {
          error: {
            code: 'VALIDATION_FAILED',
            message: 'Not a valid regular expression',
            correlationId: 'c',
          },
        },
        { status: 400 },
      ),
    );
    await renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByLabelText('Employee number pattern'));
    await user.paste(FOUR_DIGITS);
    await user.click(screen.getByRole('button', { name: 'Save employee number settings' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Not a valid regular expression');
  });

  it('keeps the error and the unsaved pad edit when only the pattern saved', async () => {
    const stored = new Map<string, { key: string; value: unknown; version: number }>(
      numberSettings.map((s) => [s.key, { ...s }]),
    );
    mockNumberSettingsApi(async ({ request, params }) => {
      const body = (await request.json()) as { value: unknown };
      if (params.key === 'import.employeeNoPadLength') {
        return HttpResponse.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Pad length rejected',
              correlationId: 'c',
            },
          },
          { status: 400 },
        );
      }
      const row = { key: String(params.key), value: body.value, version: 3 };
      stored.set(row.key, row);
      return HttpResponse.json({ setting: row });
    });
    let settingsGets = 0;
    server.use(
      http.get('/api/v1/settings', () => {
        settingsGets += 1;
        return HttpResponse.json({ data: [...stored.values()] });
      }),
    );
    await renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByLabelText('Employee number pattern'));
    await user.paste(FOUR_DIGITS);
    await user.clear(screen.getByLabelText('Import zero-pad length'));
    await user.type(screen.getByLabelText('Import zero-pad length'), '6');
    await user.click(screen.getByRole('button', { name: 'Save employee number settings' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Pad length rejected');
    // The pattern save refetches settings; wait for that, then check nothing was reset.
    await waitFor(() => expect(settingsGets).toBeGreaterThanOrEqual(2));
    expect(screen.getByLabelText('Employee number pattern')).toHaveValue(FOUR_DIGITS);
    expect(screen.getByLabelText('Import zero-pad length')).toHaveValue('6');
    expect(screen.getByRole('alert')).toHaveTextContent('Pad length rejected');
  });

  it('checks the pattern and pad length before calling the API', async () => {
    let puts = 0;
    mockNumberSettingsApi(() => {
      puts += 1;
      return HttpResponse.json({});
    });
    await renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByLabelText('Employee number pattern'));
    await user.paste('(');
    await user.clear(screen.getByLabelText('Import zero-pad length'));
    await user.type(screen.getByLabelText('Import zero-pad length'), '25');
    await user.click(screen.getByRole('button', { name: 'Save employee number settings' }));

    expect(await screen.findByText(/valid regular expression/)).toBeInTheDocument();
    expect(screen.getByText('Enter a whole number from 0 to 20.')).toBeInTheDocument();
    expect(puts).toBe(0);
  });

  it('lists settings for editing', async () => {
    mockCompanyApi(() => HttpResponse.json({ company }));
    await renderPage();

    expect(await screen.findByText('Asia/Manila')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Time zone' })).toBeInTheDocument();
  });
});
