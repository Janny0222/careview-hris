import type { RouteTable } from '../../routes/route-binder.ts';
import { ownDocumentsRoutes, type DocumentsService } from '../documents/index.ts';
import type { RbacService } from '../rbac/rbac.service.ts';
import { employeesController } from './employees.controller.ts';
import type { EmployeesService } from './employees.service.ts';

/**
 * Mounted at /api/v1/me: the signed-in user's own records. The employee always comes from the
 * session; an id parameter (a document, a correction request) only ever names one of that
 * employee's own rows and is looked up together with the session's employee (404 otherwise).
 */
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
