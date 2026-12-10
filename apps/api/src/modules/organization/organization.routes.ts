import type { RouteTable } from '../../routes/route-binder.ts';
import { organizationController } from './organization.controller.ts';
import type { OrganizationService } from './organization.service.ts';

/** Mounted at /api/v1/org. Permissions come from routeRegistry. */
export function organizationRoutes(r: RouteTable, service: OrganizationService): void {
  const c = organizationController(service);
  r.get('/:kind', c.list);
  r.post('/:kind', c.create);
  r.patch('/:kind/:id', c.update);
  r.post('/:kind/:id/archive', c.archive);
}
