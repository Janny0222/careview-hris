import type { RouteTable } from '../../routes/route-binder.ts';
import type { RbacService } from '../rbac/rbac.service.ts';
import { usersController } from './users.controller.ts';
import type { UsersService } from './users.service.ts';

/** Mounted at /api/v1/users. Permissions come from routeRegistry. */
export function usersRoutes(r: RouteTable, users: UsersService, rbac: RbacService): void {
  const c = usersController(users, rbac);
  r.get('/', c.list);
  r.post('/', c.create);
  r.patch('/:id', c.update);
  r.post('/:id/disable', c.disable);
  r.post('/:id/enable', c.enable);
  r.put('/:id/roles', c.assignRoles);
  r.post('/:id/sessions/revoke', c.revokeSessions);
}

/** Mounted at /api/v1/roles. */
export function rolesRoutes(r: RouteTable, users: UsersService, rbac: RbacService): void {
  r.get('/', usersController(users, rbac).listRoles);
}

/** Mounted at /api/v1/auth: the public `POST /activate`. */
export function activationRoutes(r: RouteTable, users: UsersService, rbac: RbacService): void {
  r.post('/activate', usersController(users, rbac).activate);
}
