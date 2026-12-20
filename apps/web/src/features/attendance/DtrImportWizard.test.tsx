import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fireEvent } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import type { DtrBatch, DuplicateFile } from './api';
import {
  BATCH_ID,
  COMMIT_JOB,
  DTR_PREVIEW,
  DTR_ROWS,
  DTR_STATS,
  HEADERS,
  makeBatch,
  SAMPLES,
  VALIDATE_JOB,
} from './fixtures';

preloadPages(
  () => import('@/features/attendance/DtrImportWizard'),
  () => import('@/features/attendance/RecordsPage'),
);

// A short poll interval keeps the job-driven steps fast.
vi.mock('@/hooks/useJobProgress', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useJobProgress')>();
  return {
    ...actual,
    useJobProgress: (id: string | null) => actual.useJobProgress(id, { intervalMs: 30 }),
  };
});

const DUPLICATE: DuplicateFile = {
  batchId: '0190a0b0-0000-7000-8000-0000000000aa',
  code: 'DUPLICATE_FILE',
};

interface State {
  batch: DtrBatch;
  duplicateFile: DuplicateFile | null;
  requests: Record<string, unknown>[];
  profileQueries: string[];
}

function mockApi(initial: DtrBatch = makeBatch(), duplicateFile: DuplicateFile | null = null) {
  const state: State = { batch: initial, duplicateFile, requests: [], profileQueries: [] };
  server.use(
    http.post('/api/v1/attendance-imports', async ({ request }) => {
      const body = await request.text();
      const field = (name: string) =>
        new RegExp(`name="${name}"\\r?\\n\\r?\\n([^\\r\\n]*)`).exec(body)?.[1];
      state.requests.push({
        upload: /filename="([^"]+)"/.exec(body)?.[1],
        format: field('format'),
        rangeStart: field('rangeStart'),
        rangeEnd: field('rangeEnd'),
      });
      state.batch = makeBatch({ status: 'PARSED' });
      return HttpResponse.json(
        {
          batch: state.batch,
          detection: { sheetName: 'CSV', headerRow: 1, headers: HEADERS },
          sampleRows: SAMPLES,
          profileApplied: false,
          duplicateFile: state.duplicateFile,
        },
        { status: 201 },
      );
    }),
    http.get('/api/v1/attendance-imports/mapping-profiles', ({ request }) => {
      state.profileQueries.push(new URL(request.url).searchParams.get('format') ?? '');
      return HttpResponse.json({
        data: [
          {
            id: 'p1',
            name: 'Cebu device',
            format: 'A',
            mapping: { employeeNo: 1, timestamp: 2 },
            dateFormat: 'MDY',
            version: 1,
          },
        ],
      });
    }),
    http.post('/api/v1/attendance-imports/mapping-profiles', async ({ request }) => {
      state.requests.push({ profile: await request.json() });
      return HttpResponse.json({ profile: { id: 'p2', name: 'x' } }, { status: 201 });
    }),
    http.get(`/api/v1/attendance-imports/${BATCH_ID}`, () =>
      HttpResponse.json({ batch: state.batch, duplicateFile: state.duplicateFile }),
    ),
    http.put(`/api/v1/attendance-imports/${BATCH_ID}/mapping`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      state.requests.push({ mapping: body });
      state.batch = {
        ...state.batch,
        status: 'MAPPED',
        version: state.batch.version + 1,
        mapping: body.mapping as DtrBatch['mapping'],
      };
      return HttpResponse.json({ batch: state.batch });
    }),
    http.post(`/api/v1/attendance-imports/${BATCH_ID}/validate`, () => {
      state.batch = { ...state.batch, status: 'VALIDATING', validateJobId: VALIDATE_JOB };
      return HttpResponse.json({ jobId: VALIDATE_JOB }, { status: 202 });
    }),
    http.get(`/api/v1/jobs/${VALIDATE_JOB}`, () => {
      state.batch = { ...state.batch, status: 'VALIDATED', stats: DTR_STATS, version: 9 };
      return HttpResponse.json({
        id: VALIDATE_JOB,
        queue: 'dtr-import',
        status: 'COMPLETED',
        progress: 100,
        message: null,
        result: null,
      });
    }),
    http.get(`/api/v1/attendance-imports/${BATCH_ID}/rows`, ({ request }) => {
      const status = new URL(request.url).searchParams.get('status');
      const data = status ? DTR_ROWS.filter((r) => r.status === status) : DTR_ROWS;
      return HttpResponse.json({ data, meta: { page: 1, pageSize: 50, total: data.length } });
    }),
    http.get(`/api/v1/attendance-imports/${BATCH_ID}/preview`, () =>
      HttpResponse.json(DTR_PREVIEW),
    ),
  );
  return state;
}

function mockConfirm(state: State, response?: (body: Record<string, unknown>) => Response | null) {
  server.use(
    http.post(`/api/v1/attendance-imports/${BATCH_ID}/confirm`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      state.requests.push({ confirm: body });
      const custom = response?.(body);
      if (custom) return custom;
      state.batch = { ...state.batch, status: 'CONFIRMED', commitJobId: COMMIT_JOB };
      return HttpResponse.json({ jobId: COMMIT_JOB }, { status: 202 });
    }),
  );
}

const validated = (overrides: Partial<DtrBatch> = {}) =>
  makeBatch({ status: 'VALIDATED', stats: DTR_STATS, version: 9, ...overrides });

function renderWizard(path = '/attendance/import', overrides?: Parameters<typeof makeMe>[1]) {
  return renderRoutes(routes, { me: makeMe(['SUPER_ADMIN'], overrides), initialEntries: [path] });
}

const csv = () =>
  new File(['Emp No,Date/Time,State\n'], 'biometrics-dec-a.csv', { type: 'text/csv' });

async function upload(
  user: ReturnType<typeof userEvent.setup>,
  range = ['2026-12-01', '2026-12-15'],
) {
  fireEvent.change(await screen.findByLabelText('Range start'), { target: { value: range[0] } });
  fireEvent.change(screen.getByLabelText('Range end'), { target: { value: range[1] } });
  await user.upload(screen.getByLabelText('Choose file'), csv());
}

describe('DtrImportWizard: upload', () => {
  it('uploads the file with the format and the range, then shows the detected mapping', async () => {
    const state = mockApi();
    renderWizard();
    const user = userEvent.setup();
    await upload(user);
    expect(await screen.findByRole('heading', { name: 'Map columns' })).toBeInTheDocument();
    expect(state.requests[0]).toEqual({
      upload: 'biometrics-dec-a.csv',
      format: 'A',
      rangeStart: '2026-12-01',
      rangeEnd: '2026-12-15',
    });
    expect(screen.getByLabelText('Emp No')).toHaveValue('employeeNo');
    expect(screen.getByText('0101, 0101, 0102')).toBeInTheDocument();
  });

  it('sends the chosen format B', async () => {
    const state = mockApi();
    renderWizard();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('radio', { name: /Format B/ }));
    await upload(user);
    await screen.findByRole('heading', { name: 'Map columns' });
    expect(state.requests[0]).toMatchObject({ format: 'B' });
  });

  it('needs both dates, and a range of at most 31 days, before uploading', async () => {
    const state = mockApi();
    renderWizard();
    const user = userEvent.setup();
    await user.upload(await screen.findByLabelText('Choose file'), csv());
    expect(await screen.findByText('Enter the first date of the file.')).toBeVisible();
    expect(screen.getByText('Enter the last date of the file.')).toBeVisible();
    await upload(user, ['2026-12-01', '2027-02-01']);
    expect(await screen.findByText('The range cannot be longer than 31 days.')).toBeVisible();
    expect(state.requests).toHaveLength(0);
  });

  it('warns about a file imported before and asks for an override reason', async () => {
    mockApi(makeBatch(), DUPLICATE);
    renderWizard();
    const user = userEvent.setup();
    await upload(user);
    expect(await screen.findByText('This file was already imported')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Continue with this file' }));
    expect(await screen.findByText('Enter a reason for importing this file again.')).toBeVisible();
    await user.type(screen.getByLabelText('Override reason'), 'The device clock was wrong');
    await user.click(screen.getByRole('button', { name: 'Continue with this file' }));
    expect(await screen.findByRole('heading', { name: 'Map columns' })).toBeInTheDocument();
  });

  it('shows the server message when the file is rejected', async () => {
    server.use(
      http.post('/api/v1/attendance-imports', () =>
        HttpResponse.json(
          { error: { code: 'FILE_REJECTED', message: 'No DTR header row was found' } },
          { status: 422 },
        ),
      ),
    );
    renderWizard();
    await upload(userEvent.setup());
    expect(await screen.findByText('No DTR header row was found')).toBeVisible();
  });

  it('is not available without attendance:import', async () => {
    mockApi();
    renderWizard('/attendance/import', { permissions: ['attendance:read:all'] });
    expect(await screen.findByText("You don't have access")).toBeInTheDocument();
  });
});

describe('DtrImportWizard: map columns', () => {
  it('lists only DTR profiles of the batch format and applies the chosen one', async () => {
    const state = mockApi(makeBatch({ mapping: { employeeNo: 0, timestamp: 1 } }));
    renderWizard(`/attendance/import/${BATCH_ID}`);
    const user = userEvent.setup();
    await screen.findByRole('option', { name: 'Cebu device' });
    expect(state.profileQueries[0]).toBe('A');
    await user.selectOptions(screen.getByLabelText('Saved profile'), 'p1');
    expect(screen.getByLabelText('Date/Time')).toHaveValue('employeeNo');
    expect(screen.getByLabelText('State')).toHaveValue('timestamp');
    expect(screen.getByLabelText('Date format in text cells')).toHaveValue('MDY');
  });

  it('only offers the fields of the format', async () => {
    mockApi(makeBatch());
    renderWizard(`/attendance/import/${BATCH_ID}`);
    const select = await screen.findByLabelText('Emp No');
    const options = within(select)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual([
      'Do not import',
      'Employee Number',
      'Timestamp',
      'Log Type',
      'Device ID',
    ]);
  });

  it('blocks validation while a required column is unmapped', async () => {
    mockApi(makeBatch());
    renderWizard(`/attendance/import/${BATCH_ID}`);
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText('Date/Time'), '');
    expect(await screen.findByText(/Map these required columns: Timestamp/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Validate file' })).toBeDisabled();
  });

  it('saves a profile with the name and the batch', async () => {
    const state = mockApi(makeBatch());
    renderWizard(`/attendance/import/${BATCH_ID}`);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Save as profile'), 'Cebu device 2');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText(/Profile saved/)).toBeInTheDocument();
    expect(state.requests).toContainEqual({
      profile: { name: 'Cebu device 2', batchId: BATCH_ID },
    });
  });

  it('shows a mapping problem at the field it names', async () => {
    mockApi(makeBatch());
    server.use(
      http.put(`/api/v1/attendance-imports/${BATCH_ID}/mapping`, () =>
        HttpResponse.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Timestamp must be mapped',
              details: { field: 'timestamp' },
            },
          },
          { status: 400 },
        ),
      ),
    );
    renderWizard(`/attendance/import/${BATCH_ID}`);
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText('State'), '');
    await user.click(screen.getByRole('button', { name: 'Validate file' }));
    expect(await screen.findByText('Timestamp must be mapped')).toBeVisible();
    expect(screen.getByLabelText('Date/Time')).toBeInvalid();
  });
});

describe('DtrImportWizard: validate, review, confirm, results', () => {
  it('validates through the job and lands on the review', async () => {
    mockApi(makeBatch());
    renderWizard(`/attendance/import/${BATCH_ID}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Validate file' }));
    expect(
      await screen.findByRole('group', { name: '598 valid' }, { timeout: 5000 }),
    ).toBeVisible();
    expect(screen.getByRole('group', { name: '12 warnings' })).toBeVisible();
    expect(screen.getByRole('group', { name: '6 errors' })).toBeVisible();
  });

  it('reviews row counts, issues in 24-hour times and the per-employee calendar strip', async () => {
    mockApi(validated());
    renderWizard(`/attendance/import/${BATCH_ID}`);
    const user = userEvent.setup();
    expect(await screen.findByText(/These are row counts/)).toBeVisible();
    expect(screen.getByText(/4 rows have an unknown employee number/)).toBeVisible();
    const row = (await screen.findByText('0099')).closest('tr')!;
    expect(within(row).getByText('08:00 IN')).toBeInTheDocument();
    expect(within(row).getByText('UNKNOWN_EMPLOYEE')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download error report' })).toBeInTheDocument();
    // The strip: Dec 1 complete, Dec 2 incomplete in a locked period, Dec 5 holiday.
    expect(await screen.findByRole('img', { name: 'Dec 1, 2026: Complete' })).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'Dec 2, 2026: Incomplete, locked period' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Dec 5, 2026: Holiday' })).toBeInTheDocument();
    expect(screen.getByText(/1 day needs review afterwards/)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /Warnings/ }));
    expect(await screen.findByText('0012')).toBeInTheDocument();
  });

  it('confirms after "I reviewed 12 warnings" and shows rows and logs counted separately', async () => {
    const state = mockApi(validated());
    mockConfirm(state);
    server.use(
      http.get(`/api/v1/jobs/${COMMIT_JOB}`, () => {
        state.batch = {
          ...state.batch,
          status: 'COMPLETED',
          stats: {
            ...DTR_STATS,
            logsInserted: 1190,
            logsAlreadyStored: 40,
            logsLinked: 6,
            logsSuperseded: 2,
            logsRestored: 1,
          },
        };
        return HttpResponse.json({
          id: COMMIT_JOB,
          queue: 'dtr-import',
          status: 'COMPLETED',
          progress: 100,
          message: null,
          result: null,
        });
      }),
    );
    renderWizard(`/attendance/import/${BATCH_ID}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Continue to confirm' }));
    const confirm = screen.getByRole('button', { name: 'Confirm import' });
    expect(confirm).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: 'I reviewed 12 warnings' }));
    await user.click(confirm);
    expect(
      await screen.findByRole('heading', { name: 'Import complete' }, { timeout: 5000 }),
    ).toBeVisible();
    expect(state.requests).toContainEqual({ confirm: { reviewedWarnings: true, version: 9 } });

    const rows = screen.getByRole('group', { name: 'Rows in the file' });
    expect(within(rows).getByRole('group', { name: '616 rows in file' })).toBeVisible();
    expect(within(rows).getByRole('group', { name: '4 unknown employee rows' })).toBeVisible();
    expect(within(rows).getByRole('group', { name: '2 already imported rows' })).toBeVisible();
    const logs = screen.getByRole('group', { name: 'Logs written' });
    expect(within(logs).getByRole('group', { name: '1190 logs inserted' })).toBeVisible();
    expect(within(logs).getByRole('group', { name: '40 logs already stored' })).toBeVisible();
    expect(within(logs).getByRole('group', { name: '6 logs linked to employees' })).toBeVisible();
    expect(within(logs).getByRole('group', { name: '2 logs superseded' })).toBeVisible();
    expect(within(logs).getByRole('group', { name: '1 logs restored' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'View attendance records' })).toHaveAttribute(
      'href',
      '/attendance/records?from=2026-12-01&to=2026-12-15',
    );
  });

  it('shows the override reason at confirm when the batch is a duplicate, and sends it', async () => {
    const state = mockApi(validated(), DUPLICATE);
    mockConfirm(state);
    renderWizard(`/attendance/import/${BATCH_ID}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Continue to confirm' }));
    await user.click(screen.getByRole('checkbox', { name: 'I reviewed 12 warnings' }));
    await user.click(screen.getByRole('button', { name: 'Confirm import' }));
    expect(await screen.findByText('Enter a reason for importing this file again.')).toBeVisible();
    await user.type(screen.getByLabelText('Override reason'), 'The device clock was wrong');
    await user.click(screen.getByRole('button', { name: 'Confirm import' }));
    await screen.findByRole('heading', { name: /Importing/ });
    expect(state.requests).toContainEqual({
      confirm: { reviewedWarnings: true, overrideReason: 'The device clock was wrong', version: 9 },
    });
  });

  it('shows DUPLICATE_FILE from the confirm as an override-reason error, then resubmits with it', async () => {
    const state = mockApi(validated());
    mockConfirm(state, (body) =>
      body.overrideReason === undefined
        ? HttpResponse.json(
            {
              error: {
                code: 'DUPLICATE_FILE',
                message: 'This file was already imported for an overlapping range',
                details: { batchId: DUPLICATE.batchId, field: 'overrideReason' },
              },
            },
            { status: 409 },
          )
        : null,
    );
    renderWizard(`/attendance/import/${BATCH_ID}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Continue to confirm' }));
    expect(screen.queryByLabelText('Override reason')).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'I reviewed 12 warnings' }));
    await user.click(screen.getByRole('button', { name: 'Confirm import' }));
    expect(
      await screen.findByText('This file was already imported for an overlapping range', {
        selector: 'p',
      }),
    ).toBeVisible();
    await user.type(screen.getByLabelText('Override reason'), 'Re-export after a fix');
    await user.click(screen.getByRole('button', { name: 'Confirm import' }));
    await screen.findByRole('heading', { name: /Importing/ });
    expect(state.requests.at(-1)).toEqual({
      confirm: { reviewedWarnings: true, overrideReason: 'Re-export after a fix', version: 9 },
    });
  });

  it.each([
    ['VERSION_CONFLICT', 'Someone else changed this. Reload to see the latest.'],
    ['INVALID_STATE', 'Only a VALIDATED batch can be confirmed; this one is CONFIRMED'],
  ])('shows %s from the confirm as a form error', async (code, shown) => {
    const state = mockApi(validated());
    mockConfirm(state, () =>
      HttpResponse.json(
        {
          error: {
            code,
            message: 'Only a VALIDATED batch can be confirmed; this one is CONFIRMED',
          },
        },
        { status: 409 },
      ),
    );
    renderWizard(`/attendance/import/${BATCH_ID}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Continue to confirm' }));
    await user.click(screen.getByRole('checkbox', { name: 'I reviewed 12 warnings' }));
    await user.click(screen.getByRole('button', { name: 'Confirm import' }));
    expect(await screen.findByText(shown)).toBeVisible();
  });

  it('shows a failed commit with the logs saved so far', async () => {
    mockApi(
      validated({
        status: 'FAILED',
        commitJobId: COMMIT_JOB,
        stats: { ...DTR_STATS, logsInserted: 300 },
      }),
    );
    server.use(
      http.get(`/api/v1/jobs/${COMMIT_JOB}`, () =>
        HttpResponse.json({
          id: COMMIT_JOB,
          queue: 'dtr-import',
          status: 'FAILED',
          progress: 40,
          message: 'The commit stopped on a locked period',
          result: null,
        }),
      ),
    );
    renderWizard(`/attendance/import/${BATCH_ID}`);
    expect(await screen.findByText('The commit stopped on a locked period')).toBeVisible();
    expect(screen.getByText(/300 so far/)).toBeVisible();
  });

  it('says so when the batch was cancelled', async () => {
    mockApi(makeBatch({ status: 'CANCELLED' }));
    renderWizard(`/attendance/import/${BATCH_ID}`);
    expect(await screen.findByText('This import was cancelled')).toBeVisible();
  });
});
