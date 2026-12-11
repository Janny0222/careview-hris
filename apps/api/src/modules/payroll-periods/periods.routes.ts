import type { RouteTable } from '../../routes/route-binder.ts';
import { periodsController } from './periods.controller.ts';
import type { PeriodsService } from './periods.service.ts';

/** Mounted at /api/v1/payroll-periods. Permissions come from routeRegistry. */
export function periodsRoutes(r: RouteTable, service: PeriodsService): void {
  const c = periodsController(service);
  r.get('/', c.list);
  r.post('/', c.create);
  r.patch('/:id', c.update);
}
