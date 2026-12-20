import type { RouteTable } from '../../routes/route-binder.ts';
import {
  holidaysController,
  payRulesController,
  policiesController,
} from './holidays.controller.ts';
import type { HolidaysService } from './holidays.service.ts';
import type { PayRulesService } from './pay-rules.service.ts';
import type { PoliciesService } from './policies.service.ts';

/** Mounted at /api/v1/holidays. Permissions come from routeRegistry. */
export function holidaysRoutes(r: RouteTable, service: HolidaysService): void {
  const c = holidaysController(service);
  r.get('/', c.list);
  r.post('/', c.create);
  r.patch('/:id', c.update);
  r.delete('/:id', c.remove);
}

/** Mounted at /api/v1/me: the signed-in employee's holidays. */
export function ownHolidaysRoutes(r: RouteTable, service: HolidaysService): void {
  r.get('/holidays', holidaysController(service).own);
}

/** Mounted at /api/v1/attendance-policies. */
export function policiesRoutes(r: RouteTable, service: PoliciesService): void {
  const c = policiesController(service);
  r.get('/', c.list);
  r.post('/', c.create);
  r.get('/:id', c.get);
  r.patch('/:id', c.update);
  r.post('/:id/activate', c.activate);
}

/** Mounted at /api/v1/holiday-pay-rules. */
export function payRulesRoutes(r: RouteTable, service: PayRulesService): void {
  const c = payRulesController(service);
  r.get('/', c.list);
  r.post('/', c.create);
  r.get('/:id', c.get);
  r.patch('/:id', c.update);
  r.post('/:id/activate', c.activate);
  r.post('/:id/retire', c.retire);
}
