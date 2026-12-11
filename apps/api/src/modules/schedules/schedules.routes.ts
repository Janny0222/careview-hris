import type { RouteTable } from '../../routes/route-binder.ts';
import { schedulesController } from './schedules.controller.ts';
import type { SchedulesService } from './schedules.service.ts';

/** Mounted at /api/v1/schedules. Permissions come from routeRegistry. */
export function schedulesRoutes(r: RouteTable, service: SchedulesService): void {
  const c = schedulesController(service);
  r.get('/', c.list);
  r.post('/', c.create);
  r.get('/:id', c.get);
  r.patch('/:id', c.update);
  r.post('/:id/archive', c.archive);
}

/** Mounted at /api/v1/schedule-assignments. */
export function scheduleAssignmentsRoutes(r: RouteTable, service: SchedulesService): void {
  const c = schedulesController(service);
  r.get('/', c.listAssignments);
  r.post('/', c.createAssignment);
  r.patch('/:id', c.updateAssignment);
  r.delete('/:id', c.deleteAssignment);
}

/** Mounted at /api/v1/schedule-overrides. */
export function scheduleOverridesRoutes(r: RouteTable, service: SchedulesService): void {
  const c = schedulesController(service);
  r.get('/', c.listOverrides);
  r.post('/', c.createOverride);
  r.delete('/:id', c.deleteOverride);
}

/** Mounted at /api/v1/employees: an employee's resolved calendar. */
export function employeeScheduleRoutes(r: RouteTable, service: SchedulesService): void {
  r.get('/:id/schedule', schedulesController(service).employeeCalendar);
}

/** Mounted at /api/v1/me: the signed-in employee's own resolved calendar. */
export function ownScheduleRoutes(r: RouteTable, service: SchedulesService): void {
  r.get('/schedule', schedulesController(service).ownCalendar);
}
