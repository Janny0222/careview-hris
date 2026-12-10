import type { RoleCode } from '@careview/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { BRANCH, DEPARTMENT, EMP_TYPE, EMPLOYEE, POSITION, ROW } from './fixtures';

preloadPages(() => import('@/features/employees/EmployeesPage'));

function mockDirectory(total = 1) {
  const queries: URLSearchParams[] = [];
  server.use(
    http.get('/api/v1/employees', ({ request }) => {
      const params = new URL(request.url).searchParams;
      queries.push(params);
      const page = Number(params.get('page') ?? '1');
      return HttpResponse.json({ data: [ROW], meta: { page, pageSize: 25, total } });
    }),
    http.get('/api/v1/org/branches', () =>
      HttpResponse.json({ data: [{ ...BRANCH, archivedAt: null, version: 1 }] }),
    ),
    http.get('/api/v1/org/departments', () =>
      HttpResponse.json({ data: [{ ...DEPARTMENT, archivedAt: null, version: 1 }] }),
    ),
    http.get(`/api/v1/employees/${ROW.id}`, () => HttpResponse.json({ employee: EMPLOYEE })),
  );
  return queries;
}

async function renderDirectory(role: RoleCode, path = '/employees') {
  const view = renderRoutes(routes, { me: makeMe([role]), initialEntries: [path] });
  await screen.findByText('Santos, Maria Lopez');
  return view;
}

describe('EmployeesPage', () => {
  it('searches once after the debounce, with the typed text', async () => {
    const queries = mockDirectory();
    await renderDirectory('PAYROLL_OFFICER');
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Search'), '0007');

    await waitFor(() => expect(queries.filter((p) => p.get('q') === '0007')).toHaveLength(1));
    // No request went out for the partial text.
    expect(queries.map((p) => p.get('q')).filter((q) => q && q !== '0007')).toEqual([]);
  });

  it('adds the branch filter', async () => {
    const queries = mockDirectory();
    await renderDirectory('PAYROLL_OFFICER');
    const user = userEvent.setup();

    await user.selectOptions(await screen.findByLabelText('Branch'), 'Head Office');

    await waitFor(() => expect(queries.some((p) => p.get('branchId') === BRANCH.id)).toBe(true));
  });

  it('pages on the server', async () => {
    const queries = mockDirectory(30);
    await renderDirectory('PAYROLL_OFFICER');
    const user = userEvent.setup();

    expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));

    await waitFor(() => expect(queries.some((p) => p.get('page') === '2')).toBe(true));
    expect(queries[0]?.get('pageSize')).toBe('25');
  });

  it('shows the employee number exactly, with its leading zeros', async () => {
    mockDirectory();
    await renderDirectory('PAYROLL_OFFICER');
    expect(screen.getByRole('cell', { name: '0007' })).toBeInTheDocument();
  });

  it('opens the drawer on a row click and shows the name', async () => {
    mockDirectory();
    const { router } = await renderDirectory('PAYROLL_OFFICER');
    const user = userEvent.setup();

    await user.click(screen.getByRole('cell', { name: '0007' }));

    expect(await screen.findByRole('heading', { name: 'Maria Lopez Santos' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/employees/0007');
  });

  it('keeps the filters when the drawer is closed', async () => {
    const queries = mockDirectory();
    const { router } = await renderDirectory('PAYROLL_OFFICER');
    const user = userEvent.setup();

    await user.selectOptions(await screen.findByLabelText('Branch'), 'Head Office');
    await waitFor(() => expect(queries.some((p) => p.get('branchId') === BRANCH.id)).toBe(true));
    await user.click(screen.getByRole('cell', { name: '0007' }));
    const drawer = await screen.findByRole('dialog');
    await user.click(within(drawer).getByRole('button', { name: 'Close' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/employees'));
    expect(screen.getByLabelText('Branch')).toHaveValue(BRANCH.id);
  });

  it('is read-only for a bookkeeper: a row click opens nothing', async () => {
    mockDirectory();
    const { router } = await renderDirectory('BOOKKEEPER');
    const user = userEvent.setup();

    await user.click(screen.getByRole('cell', { name: '0007' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/employees');
    expect(screen.queryByRole('button', { name: 'Add employee' })).not.toBeInTheDocument();
  });

  it('sends a bookkeeper back to the directory from a record URL', async () => {
    mockDirectory();
    const { router } = await renderDirectory('BOOKKEEPER', '/employees/0007');
    expect(router.state.location.pathname).toBe('/employees');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('adds an employee with the salary sent as text and leading zeros kept', async () => {
    mockDirectory();
    let body: unknown;
    const org = (record: object) =>
      HttpResponse.json({ data: [{ ...record, archivedAt: null, version: 1 }] });
    server.use(
      http.get('/api/v1/org/positions', () =>
        org({ ...POSITION, title: 'Clerk', departmentId: null }),
      ),
      http.get('/api/v1/org/cost-centers', () => HttpResponse.json({ data: [] })),
      http.get('/api/v1/org/employment-types', () => org(EMP_TYPE)),
      http.post('/api/v1/employees', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(
          { employee: { ...EMPLOYEE, employeeNo: '0008' } },
          { status: 201 },
        );
      }),
    );
    await renderDirectory('SUPER_ADMIN');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'Add employee' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add employee' });
    await user.click(within(dialog).getByRole('button', { name: 'Add employee' }));
    expect(await within(dialog).findByText('Enter the employee number.')).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText('Employee no.'), '0008');
    await user.type(within(dialog).getByLabelText('Last name'), 'Reyes');
    await user.type(within(dialog).getByLabelText('First name'), 'Ana');
    await user.selectOptions(await within(dialog).findByLabelText('Branch'), 'Head Office');
    await user.selectOptions(within(dialog).getByLabelText('Department'), 'Operations');
    await user.selectOptions(within(dialog).getByLabelText('Position'), 'Clerk');
    await user.selectOptions(within(dialog).getByLabelText('Employment type'), 'Regular');
    await user.type(within(dialog).getByLabelText('Base rate (PHP)'), '30000.50');
    await user.click(within(dialog).getByRole('button', { name: 'Add employee' }));

    await waitFor(() => expect(body).toBeDefined());
    expect(body).toMatchObject({
      employeeNo: '0008',
      lastName: 'Reyes',
      firstName: 'Ana',
      status: 'ACTIVE',
      employment: { branchId: BRANCH.id, positionId: POSITION.id, costCenterId: null },
      salary: { salaryType: 'MONTHLY', baseRate: '30000.50', isMinimumWageEarner: false },
    });
  });
});
