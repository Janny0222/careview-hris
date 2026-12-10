import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import type { ImportBatch, ImportRow } from './api';

preloadPages(
  () => import('@/features/employee-imports/ImportWizardPage'),
  () => import('@/features/employees/EmployeesPage'),
);

// Lets one test shorten the poll interval (and so the back-off) without slowing the others.
const poll = vi.hoisted(() => ({ intervalMs: 1000 }));
vi.mock('@/hooks/useJobProgress', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useJobProgress')>();
  return {
    ...actual,
    useJobProgress: (id: string | null) =>
      actual.useJobProgress(id, { intervalMs: poll.intervalMs }),
  };
});

afterEach(() => {
  poll.intervalMs = 1000;
});

const BATCH_ID = '0190a0b0-0000-7000-8000-0000000000b1';
const VALIDATE_JOB = '0190a0b0-0000-7000-8000-0000000000c1';
const COMMIT_JOB = '0190a0b0-0000-7000-8000-0000000000c2';

const HEADERS = ['Employee Number', 'Last Name', 'First Name'];
const SAMPLES = [
  ['0001', 'Reyes', 'Ana'],
  ['0002', 'Cruz', 'Ben'],
  ['0003', 'Lim', 'Cara'],
];

const STATS = { total: 50, valid: 40, warning: 2, invalid: 6, duplicate: 2, new: 38, update: 4 };

function makeBatch(overrides: Partial<ImportBatch> = {}): ImportBatch {
  return {
    id: BATCH_ID,
    originalName: 'masterlist.csv',
    status: 'PARSED',
    sheetName: 'CSV',
    headerRow: 1,
    headers: HEADERS,
    mapping: { employeeNo: 0, lastName: 1, firstName: 2 },
    dateFormat: 'ISO',
    mappingProfileId: null,
    mode: null,
    sensitiveGroups: [],
    stats: null,
    hasErrorReport: true,
    validateJobId: null,
    commitJobId: null,
    version: 1,
    ...overrides,
  };
}

const COMMITTED = {
  created: 38,
  updated: 4,
  unchanged: 0,
  skipped: 8,
  failed: 0,
  salaryChangesApplied: 4,
};

const ROWS: ImportRow[] = [
  {
    rowNo: 43,
    employeeNo: '0043',
    status: 'INVALID',
    action: 'CREATE',
    issues: [{ code: 'REQUIRED', field: 'branch', message: 'Branch is required' }],
    lastName: 'Tan',
    firstName: 'Dino',
  },
  {
    rowNo: 7,
    employeeNo: '0007',
    status: 'WARNING',
    action: 'UPDATE',
    issues: [{ code: 'PADDED', message: 'Employee number was padded' }],
    lastName: 'Go',
    firstName: 'Eli',
    diff: [{ field: 'sss', from: '****1234', to: '****5678' }],
  },
];

/** A stateful stand-in for the import endpoints, advanced by the wizard's own requests. */
function mockImportApi(initial: ImportBatch = makeBatch()) {
  const state = { batch: initial, jobPolls: 0, requests: [] as Record<string, unknown>[] };
  server.use(
    http.post('/api/v1/employee-imports', async ({ request }) => {
      // jsdom's File is not undici's, so read the multipart text instead of request.formData().
      const contentType = request.headers.get('content-type') ?? '';
      const body = await request.text();
      state.requests.push({
        upload: /filename="([^"]+)"/.exec(body)?.[1],
        multipart: contentType.startsWith('multipart/form-data'),
      });
      state.batch = makeBatch();
      return HttpResponse.json(
        {
          batch: state.batch,
          detection: { sheetName: 'CSV', headerRow: 1, headers: HEADERS },
          sampleRows: SAMPLES,
          profileApplied: false,
        },
        { status: 201 },
      );
    }),
    http.get(`/api/v1/employee-imports/${BATCH_ID}`, () =>
      HttpResponse.json({ batch: state.batch }),
    ),
    http.put(`/api/v1/employee-imports/${BATCH_ID}/mapping`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      state.requests.push({ mapping: body });
      state.batch = {
        ...state.batch,
        status: 'MAPPED',
        version: state.batch.version + 1,
        mapping: body.mapping as ImportBatch['mapping'],
      };
      return HttpResponse.json({ batch: state.batch });
    }),
    http.post('/api/v1/import-mapping-profiles', async ({ request }) => {
      state.requests.push({ profile: await request.json() });
      return HttpResponse.json({ profile: { id: 'p1', name: 'x' } }, { status: 201 });
    }),
    http.post(`/api/v1/employee-imports/${BATCH_ID}/validate`, () => {
      state.batch = { ...state.batch, status: 'VALIDATING', validateJobId: VALIDATE_JOB };
      return HttpResponse.json({ jobId: VALIDATE_JOB }, { status: 202 });
    }),
    http.get(`/api/v1/jobs/${VALIDATE_JOB}`, () => {
      state.jobPolls += 1;
      const seq = [
        { status: 'QUEUED', progress: 0 },
        { status: 'RUNNING', progress: 50 },
        { status: 'COMPLETED', progress: 100 },
      ] as const;
      const step = seq[Math.min(state.jobPolls, seq.length) - 1]!;
      if (step.status === 'COMPLETED') {
        state.batch = { ...state.batch, status: 'VALIDATED', stats: STATS, version: 9 };
      }
      return HttpResponse.json({
        id: VALIDATE_JOB,
        queue: 'employee-import',
        message: null,
        result: null,
        ...step,
      });
    }),
    http.get(`/api/v1/employee-imports/${BATCH_ID}/rows`, ({ request }) => {
      const status = new URL(request.url).searchParams.get('status');
      const data = status ? ROWS.filter((r) => r.status === status) : ROWS;
      return HttpResponse.json({ data, meta: { page: 1, pageSize: 50, total: data.length } });
    }),
    http.post(`/api/v1/employee-imports/${BATCH_ID}/confirm`, async ({ request }) => {
      state.requests.push({ confirm: await request.json() });
      state.batch = { ...state.batch, status: 'CONFIRMED', commitJobId: COMMIT_JOB };
      return HttpResponse.json({ jobId: COMMIT_JOB }, { status: 202 });
    }),
  );
  return state;
}

function renderWizard(path = '/employees/import') {
  return renderRoutes(routes, { me: makeMe(['SUPER_ADMIN']), initialEntries: [path] });
}

const csv = () =>
  new File(['Employee Number,Last Name,First Name\n'], 'masterlist.csv', { type: 'text/csv' });

describe('ImportWizardPage', () => {
  it('uploads multipart and shows the detected mapping with sample values', async () => {
    const state = mockImportApi();
    renderWizard();
    const user = userEvent.setup();

    await user.upload(await screen.findByLabelText('Choose file'), csv());

    expect(await screen.findByRole('heading', { name: 'Map columns' })).toBeInTheDocument();
    expect(state.requests[0]).toEqual({ upload: 'masterlist.csv', multipart: true });
    expect(screen.getByLabelText('Employee Number')).toHaveValue('employeeNo');
    expect(screen.getByText('0001, 0002, 0003')).toBeInTheDocument();
    // All three columns were detected, so each is marked.
    expect(screen.getAllByText('Auto-detected')).toHaveLength(3);
  });

  it('shows the server message when the file is rejected', async () => {
    server.use(
      http.post('/api/v1/employee-imports', () =>
        HttpResponse.json(
          { error: { code: 'FILE_REJECTED', message: 'Save the file as CSV UTF-8' } },
          { status: 422 },
        ),
      ),
    );
    renderWizard();
    const user = userEvent.setup();

    await user.upload(await screen.findByLabelText('Choose file'), csv());

    expect(await screen.findByRole('alert')).toHaveTextContent('Save the file as CSV UTF-8');
  });

  it('flags a field chosen for two columns before anything is sent', async () => {
    mockImportApi(makeBatch());
    renderWizard(`/employees/import/${BATCH_ID}`);
    const user = userEvent.setup();

    await user.selectOptions(await screen.findByLabelText('First Name'), 'lastName');

    expect(await screen.findByText(/already used by "Last Name"/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Validate file' })).toBeDisabled();
  });

  it('shows the API rejection of a mapping at the field it names', async () => {
    mockImportApi(makeBatch());
    // The real envelope: a generic message, with the detail and its path in `details`.
    server.use(
      http.put(`/api/v1/employee-imports/${BATCH_ID}/mapping`, () =>
        HttpResponse.json(
          {
            error: {
              code: 'VALIDATION_FAILED',
              message: 'Invalid request',
              details: [
                {
                  path: ['mapping', 'lastName'],
                  message: 'Each column can be mapped to one field only',
                },
              ],
            },
          },
          { status: 400 },
        ),
      ),
    );
    renderWizard(`/employees/import/${BATCH_ID}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Validate file' }));

    const select = await screen.findByLabelText('Last Name');
    const message = await screen.findByText('Each column can be mapped to one field only');
    expect(select).toBeInvalid();
    expect(select).toHaveAccessibleDescription('Each column can be mapped to one field only');
    expect(message).toHaveAttribute('role', 'alert');
    // Not duplicated in a page-level alert, and not the generic message.
    expect(screen.queryByText('Invalid request')).not.toBeInTheDocument();
  });

  it('shows an unplaced API rejection in the page alert', async () => {
    mockImportApi(makeBatch());
    server.use(
      http.put(`/api/v1/employee-imports/${BATCH_ID}/mapping`, () =>
        HttpResponse.json(
          { error: { code: 'VALIDATION_FAILED', message: 'Invalid request' } },
          { status: 400 },
        ),
      ),
    );
    renderWizard(`/employees/import/${BATCH_ID}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Validate file' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid request');
  });

  it('saves a profile with the name and the batch', async () => {
    const state = mockImportApi(makeBatch());
    renderWizard(`/employees/import/${BATCH_ID}`);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Save as profile'), 'HR masterlist');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    expect(await screen.findByText(/Profile saved/)).toBeInTheDocument();
    expect(state.requests).toContainEqual({
      profile: { name: 'HR masterlist', batchId: BATCH_ID },
    });
    // The mapping was stored first, so the profile copies it.
    expect(state.requests.findIndex((r) => 'mapping' in r)).toBeLessThan(
      state.requests.findIndex((r) => 'profile' in r),
    );
  });

  it('validates through the job, reviews, confirms with a reason and shows the results', async () => {
    const state = mockImportApi(makeBatch());
    server.use(
      http.get(`/api/v1/jobs/${COMMIT_JOB}`, () => {
        state.batch = {
          ...state.batch,
          status: 'COMPLETED',
          stats: { ...STATS, committed: COMMITTED },
        };
        return HttpResponse.json({
          id: COMMIT_JOB,
          queue: 'employee-import',
          status: 'COMPLETED',
          progress: 100,
          message: null,
          result: null,
        });
      }),
    );
    renderWizard(`/employees/import/${BATCH_ID}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Validate file' }));
    expect(await screen.findByRole('heading', { name: /Validating/ })).toBeInTheDocument();
    expect(await screen.findByText('Checking rows… 50%')).toBeInTheDocument();

    // Review: the stats and the error rows.
    expect(await screen.findByRole('group', { name: '40 valid' }, { timeout: 5000 })).toBeVisible();
    expect(screen.getByRole('group', { name: '2 warnings' })).toBeVisible();
    expect(screen.getByRole('group', { name: '6 errors' })).toBeVisible();
    expect(screen.getByRole('group', { name: '2 duplicates' })).toBeVisible();
    expect(state.jobPolls).toBe(3);
    const errorRow = (await screen.findByText('0043')).closest('tr')!;
    expect(within(errorRow).getByText('REQUIRED')).toBeInTheDocument();
    expect(screen.queryByText('0007')).not.toBeInTheDocument();

    // Warnings show the update diff, gov IDs as last 4 only.
    await user.click(screen.getByRole('tab', { name: /^Warnings/ }));
    const warnRow = (await screen.findByText('0007')).closest('tr')!;
    expect(within(warnRow).getByText(/\*\*\*\*1234 to \*\*\*\*5678/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continue to confirm' }));

    // Confirm: a ticked sensitive group needs a reason.
    await user.click(await screen.findByRole('radio', { name: /Create \+ update/ }));
    await user.click(screen.getByRole('checkbox', { name: /Salary/ }));
    await user.click(screen.getByRole('checkbox', { name: 'I reviewed 2 warnings' }));
    const start = screen.getByRole('button', { name: 'Start import' });
    expect(start).toBeDisabled();
    await user.type(screen.getByLabelText('Reason for the sensitive changes'), 'too short');
    expect(start).toBeDisabled();
    await user.type(screen.getByLabelText('Reason for the sensitive changes'), ' now long');
    expect(start).toBeEnabled();
    await user.click(start);

    expect(await screen.findByRole('heading', { name: 'Import complete' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: '38 created' })).toBeVisible();
    expect(screen.getByRole('group', { name: '4 updated' })).toBeVisible();
    expect(state.requests.at(-1)).toEqual({
      confirm: {
        mode: 'UPSERT',
        sensitiveGroups: ['salary'],
        reason: 'too short now long',
        acknowledgeWarnings: true,
        version: 9,
      },
    });
  }, 20000);

  it('shows the results of a completed batch with the error report link', async () => {
    mockImportApi(
      makeBatch({
        status: 'COMPLETED',
        stats: {
          ...STATS,
          committed: COMMITTED,
        },
        commitJobId: COMMIT_JOB,
      }),
    );
    server.use(
      http.get(`/api/v1/jobs/${COMMIT_JOB}`, () =>
        HttpResponse.json({
          id: COMMIT_JOB,
          queue: 'employee-import',
          status: 'COMPLETED',
          progress: 100,
          message: null,
          result: null,
        }),
      ),
    );
    renderWizard(`/employees/import/${BATCH_ID}`);

    expect(await screen.findByRole('group', { name: '38 created' })).toBeVisible();
    expect(screen.getByRole('group', { name: '4 updated' })).toBeVisible();
    expect(screen.getByRole('link', { name: /Download error report/ })).toHaveAttribute(
      'href',
      `/api/v1/employee-imports/${BATCH_ID}/error-report`,
    );
  });

  it('downloads the error report through the API client and shows a failure instead of saving it', async () => {
    mockImportApi(makeBatch({ status: 'COMPLETED', stats: { ...STATS, committed: COMMITTED } }));
    let fail = true;
    server.use(
      http.get(`/api/v1/employee-imports/${BATCH_ID}/error-report`, () =>
        fail
          ? HttpResponse.json(
              { error: { code: 'NOT_FOUND', message: 'This batch has no error report' } },
              { status: 404 },
            )
          : new HttpResponse('xlsx-bytes', {
              headers: { 'Content-Type': 'application/octet-stream' },
            }),
      ),
    );
    const created: Blob[] = [];
    URL.createObjectURL = (b: Blob | MediaSource) => {
      created.push(b as Blob);
      return 'blob:test';
    };
    URL.revokeObjectURL = () => undefined;
    renderWizard(`/employees/import/${BATCH_ID}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('link', { name: /Download error report/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This batch has no error report');
    expect(created).toHaveLength(0);

    fail = false;
    await user.click(screen.getByRole('link', { name: /Download error report/ }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows an error with Retry when the commit job cannot be read', async () => {
    poll.intervalMs = 10;
    mockImportApi(makeBatch({ status: 'CONFIRMED', stats: STATS, commitJobId: COMMIT_JOB }));
    let polls = 0;
    server.use(
      http.get(`/api/v1/jobs/${COMMIT_JOB}`, () => {
        polls += 1;
        return HttpResponse.json(
          { error: { code: 'NOT_FOUND', message: 'Job not found' } },
          { status: 404 },
        );
      }),
    );
    renderWizard(`/employees/import/${BATCH_ID}`);

    expect(
      await screen.findByText(/Cannot read the progress of the import/, undefined, {
        timeout: 5000,
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.queryByText('Waiting to start…')).not.toBeInTheDocument();
    const seen = polls;
    expect(seen).toBe(5);
  });

  it('shows a failed commit job message and goes back to the review', async () => {
    mockImportApi(makeBatch({ status: 'FAILED', stats: STATS, commitJobId: COMMIT_JOB }));
    server.use(
      http.get(`/api/v1/jobs/${COMMIT_JOB}`, () =>
        HttpResponse.json({
          id: COMMIT_JOB,
          queue: 'employee-import',
          status: 'FAILED',
          progress: 40,
          message: 'The commit job failed',
          result: null,
        }),
      ),
    );
    renderWizard(`/employees/import/${BATCH_ID}`);
    const user = userEvent.setup();

    expect(await screen.findByText('The commit job failed')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to review' }));

    expect(await screen.findByRole('heading', { name: 'Review' })).toBeInTheDocument();
    // A failed batch cannot be confirmed again.
    expect(screen.getByRole('button', { name: 'Continue to confirm' })).toBeDisabled();
    await waitFor(() => expect(screen.getByRole('group', { name: '40 valid' })).toBeVisible());
  });

  it('shows a second confirm as the server reports it (409)', async () => {
    mockImportApi(makeBatch({ status: 'VALIDATED', stats: STATS, version: 9 }));
    server.use(
      http.post(`/api/v1/employee-imports/${BATCH_ID}/confirm`, () =>
        HttpResponse.json(
          {
            error: {
              code: 'INVALID_STATE',
              message: 'Only a VALIDATED batch can be confirmed; this one is CONFIRMED',
            },
          },
          { status: 409 },
        ),
      ),
    );
    renderWizard(`/employees/import/${BATCH_ID}`);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Continue to confirm' }));
    await user.click(await screen.findByRole('checkbox', { name: 'I reviewed 2 warnings' }));
    await user.click(screen.getByRole('button', { name: 'Start import' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/this one is CONFIRMED/);
  });

  it('hides the Import action from a role without employee:import', async () => {
    server.use(
      http.get('/api/v1/employees', () =>
        HttpResponse.json({ data: [], meta: { page: 1, pageSize: 25, total: 0 } }),
      ),
      http.get('/api/v1/org/branches', () => HttpResponse.json({ data: [] })),
      http.get('/api/v1/org/departments', () => HttpResponse.json({ data: [] })),
    );
    renderRoutes(routes, { me: makeMe(['BOOKKEEPER']), initialEntries: ['/employees'] });

    expect(await screen.findByRole('heading', { name: 'Employees' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Import/ })).not.toBeInTheDocument();
  });
});
