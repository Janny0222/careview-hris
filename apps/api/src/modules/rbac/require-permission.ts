import type { PermissionKey } from '@careview/shared';
import type { RequestHandler } from 'express';
import { AppError } from '../../utils/app-error.ts';
import { rbacService, type RbacService } from './rbac.service.ts';

export function createRequirePermission(rbac: RbacService) {
  /**
   * Requires every one of `keys`; runs after `authenticate`. Permissions are loaded server-side
   * (cached briefly), never taken from the token.
   */
  return (...keys: PermissionKey[]): RequestHandler =>
    async (req, _res, next) => {
      if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
      const held = await rbac.getEffectivePermissions(req.auth.userId);
      if (!keys.every((k) => held.has(k))) {
        throw new AppError(403, 'FORBIDDEN', 'You do not have permission to do this', {
          required: keys,
        });
      }
      next();
    };
}

export const requirePermission = createRequirePermission(rbacService);
