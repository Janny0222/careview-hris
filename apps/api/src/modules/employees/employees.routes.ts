import type { RouteTable } from '../../routes/route-binder.ts';
import type { RbacService } from '../rbac/rbac.service.ts';
import { employeesController } from './employees.controller.ts';
import type { EmployeesService } from './employees.service.ts';

/**
 * Mounted at /api/v1/employees. Permissions come from routeRegistry. Static paths must be
 * declared before `/:id`, or the uuid check turns them into a 400.
 */
export function employeesRoutes(r: RouteTable, service: EmployeesService, rbac: RbacService): void {
  const c = employeesController(service, rbac);
  r.get('/', c.list);
  r.post('/', c.create);
  r.get('/:id', c.get);
  r.patch('/:id', c.update);
  r.post('/:id/archive', c.archive);
  r.get('/:id/history', c.history);
  r.post('/:id/employment', c.changeEmployment);
  r.post('/:id/status', c.changeStatus);
  r.post('/:id/salary', c.changeSalary);
  r.put('/:id/gov-ids', c.setGovIds);
  r.put('/:id/bank-account', c.setBankAccount);
  r.get('/:id/salary-history', c.salaryHistory);
  r.post('/:id/reveal', c.reveal);
}
