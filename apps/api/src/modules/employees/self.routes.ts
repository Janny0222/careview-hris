import type { RouteTable } from '../../routes/route-binder.ts';
import { ownDocumentsRoutes, type DocumentsService } from '../documents/index.ts';
import type { RbacService } from '../rbac/rbac.service.ts';
import { employeesController } from './employees.controller.ts';
import type { EmployeesService } from './employees.service.ts';

/** Mounted at /api/v1/me: the signed-in user's own records. No id parameter, ever. */
export function selfRoutes(
  r: RouteTable,
  service: EmployeesService,
  rbac: RbacService,
  documents: DocumentsService,
): void {
  const c = employeesController(service, rbac);
  r.get('/profile', c.ownProfile);
  ownDocumentsRoutes(r, documents);
}
