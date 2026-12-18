import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { BRANCH, DEPARTMENT, ROW } from '@/features/employees/fixtures';
import { makeMe } from '@/test/fixtures';
import { preloadPages, renderRoutes } from '@/test/render';
import { server } from '@/test/server';
import { ASSIGNMENT, DAY_SCHEDULE, NIGHT_SCHEDULE } from './fixtures';

preloadPages(() => import('@/features/attendance-setup/SchedulesPage'));

const ROTATING_ACTIVE = {
  ...NIGHT_SCHEDULE,
  id: '0190a0b0-0000-7000-8000-0000000005c3',
  code: 'ROT2',
  active: true,
};

function mockAssignments(overlap = false) {
  const calls: {
    create?: Record<string, unknown>;
    update?: Record<string, unknown>;
    del?: string;
  } = {};
  server.use(
    http.get('/api/v1/schedules', () =>
      HttpResponse.json({ data: [DAY_SCHEDULE, NIGHT_SCHEDULE, ROTATING_ACTIVE] }),
    ),
    http.get('/api/v1/schedule-assignments', () => HttpResponse.json({ data: [ASSIGNMENT] })),
    http.get('/api/v1/org/departments', () =>
      HttpResponse.json({ data: [{ ...DEPARTMENT, archivedAt: null, version: 1 }] }),
    ),
    http.get('/api/v1/org/branches', () =>
      HttpResponse.json({ data: [{ ...BRANCH, archivedAt: null, version: 1 }] }),
    ),
    http.get('/api/v1/employees', () =>
      HttpResponse.json({ data: [ROW], meta: { page: 1, pageSize: 10, total: 1 } }),
    ),
    http.post('/api/v1/schedule-assignments', async ({ request }) => {
      calls.create = (await request.json()) as Record<string, unknown>;
      if (overlap) {
        return HttpResponse.json(
          { error: { code: 'SCHEDULE_OVERLAP', message: 'The dates overlap another assignment' } },
          { status: 409 },
        );
      }
      return HttpResponse.json({ record: ASSIGNMENT }, { status: 201 });
    }),
    http.patch(`/api/v1/schedule-assignments/${ASSIGNMENT.id}`, async ({ request }) => {
      calls.update = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json({ record: ASSIGNMENT });
    }),
    http.delete(`/api/v1/schedule-assignments/${ASSIGNMENT.id}`, () => {
      calls.del = ASSIGNMENT.id;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return calls;
}

async function openTab() {
  renderRoutes(routes, {
    me: makeMe(['SUPER_ADMIN']),
    initialEntries: ['/attendance/schedules'],
  });
  const user = userEvent.setup();
  await user.click(await screen.findByRole('tab', { name: 'Assignments' }));
  await screen.findByText('Operations');
  return user;
}

describe('AssignmentsTab', () => {
  it('lists assignments with the resolved target, schedule and dates', async () => {
    mockAssignments();
    await openTab();
    const row = screen.getByRole('row', { name: /Operations/ });
    expect(within(row).getByText('Department')).toBeInTheDocument();
    expect(within(row).getByText('NIGHT')).toBeInTheDocument();
    // The valid from date and the rotation anchor are both Dec 1.
    expect(within(row).getAllByText('Dec 1, 2026')).toHaveLength(2);
    expect(within(row).getByText('Open-ended')).toBeInTheDocument();
  });

  it('assigns a schedule to a branch', async () => {
    const calls = mockAssignments();
    const user = await openTab();
    await user.click(screen.getByRole('button', { name: 'New assignment' }));
    const dialog = await screen.findByRole('dialog');

    await user.selectOptions(within(dialog).getByLabelText('Target type'), 'BRANCH');
    await user.selectOptions(await within(dialog).findByLabelText('Branch'), BRANCH.id);
    await user.selectOptions(within(dialog).getByLabelText('Schedule'), DAY_SCHEDULE.id);
    fireEvent.change(within(dialog).getByLabelText('Valid from'), {
      target: { value: '2027-01-04' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Assign schedule' }));

    await screen.findByText('Schedule assigned');
    expect(calls.create).toEqual({
      targetType: 'BRANCH',
      targetId: BRANCH.id,
      scheduleId: DAY_SCHEDULE.id,
      validFrom: '2027-01-04',
    });
  });

  it('assigns an employee found by search and asks for the anchor of a rotating schedule', async () => {
    const calls = mockAssignments();
    const user = await openTab();
    await user.click(screen.getByRole('button', { name: 'New assignment' }));
    const dialog = await screen.findByRole('dialog');

    await user.selectOptions(within(dialog).getByLabelText('Schedule'), ROTATING_ACTIVE.id);
    await user.selectOptions(
      within(dialog).getByLabelText('Employee'),
      await within(dialog).findByRole('option', { name: /Santos/ }),
    );
    fireEvent.change(within(dialog).getByLabelText('Valid from'), {
      target: { value: '2027-01-04' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Assign schedule' }));
    expect(await within(dialog).findByText('Enter the rotation anchor date.')).toBeVisible();
    expect(calls.create).toBeUndefined();

    fireEvent.change(within(dialog).getByLabelText('Rotation anchor date'), {
      target: { value: '2027-01-04' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Assign schedule' }));
    await screen.findByText('Schedule assigned');
    expect(calls.create).toEqual({
      targetType: 'EMPLOYEE',
      targetId: ROW.id,
      scheduleId: ROTATING_ACTIVE.id,
      validFrom: '2027-01-04',
      rotationAnchorDate: '2027-01-04',
    });
  });

  it('shows an overlap as a form error', async () => {
    mockAssignments(true);
    const user = await openTab();
    await user.click(screen.getByRole('button', { name: 'New assignment' }));
    const dialog = await screen.findByRole('dialog');
    await user.selectOptions(within(dialog).getByLabelText('Target type'), 'DEPARTMENT');
    await user.selectOptions(await within(dialog).findByLabelText('Department'), DEPARTMENT.id);
    await user.selectOptions(within(dialog).getByLabelText('Schedule'), DAY_SCHEDULE.id);
    fireEvent.change(within(dialog).getByLabelText('Valid from'), {
      target: { value: '2027-01-04' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Assign schedule' }));
    expect(await within(dialog).findByText('The dates overlap another assignment')).toBeVisible();
  });

  it('end-dates an assignment of an archived schedule', async () => {
    const calls = mockAssignments();
    const user = await openTab();
    // The fixture's NIGHT schedule is archived (active: false).
    await user.click(screen.getByRole('button', { name: 'Edit assignment of Operations' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Valid to'), {
      target: { value: '2026-12-31' },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await screen.findByText('Assignment saved');
    expect(calls.update).toEqual({ validTo: '2026-12-31', version: 2 });
  });

  it('deletes after confirmation', async () => {
    const calls = mockAssignments();
    const user = await openTab();
    await user.click(screen.getByRole('button', { name: 'Remove assignment of Operations' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove assignment' }));
    await screen.findByText('Assignment removed');
    expect(calls.del).toBe(ASSIGNMENT.id);
  });
});
