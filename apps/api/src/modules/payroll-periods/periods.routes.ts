import type { RouteTable } from '../../routes/route-binder.ts';
import { periodsController, type PeriodApproval } from './periods.controller.ts';
import type { PeriodsService } from './periods.service.ts';

/** Mounted at /api/v1/payroll-periods. Permissions come from routeRegistry. */
export function periodsRoutes(
  r: RouteTable,
  service: PeriodsService,
  approval: PeriodApproval,
): void {
  const c = periodsController(service, approval);
  r.get('/', c.list);
  r.post('/', c.create);
  r.patch('/:id', c.update);
  r.post('/:id/approve-attendance', c.approveAttendance);
  r.post('/:id/reopen-attendance', c.reopenAttendance);
}
