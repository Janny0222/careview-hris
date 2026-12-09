import { singleUpload } from '../../middleware/upload.ts';
import type { RouteTable } from '../../routes/route-binder.ts';
import { importsController } from './imports.controller.ts';
import type { ImportsService } from './imports.service.ts';

/** Mounted at /api/v1/employee-imports. Permissions come from routeRegistry. */
export function importsRoutes(r: RouteTable, service: ImportsService): void {
  const c = importsController(service);
  // Static paths before `/:id` (F15).
  r.get('/template', c.template);
  r.get('/', c.list);
  r.post('/', singleUpload('file'), c.upload);
  r.get('/:id', c.get);
  r.put('/:id/mapping', c.setMapping);
  r.post('/:id/validate', c.validate);
  r.post('/:id/confirm', c.confirm);
  r.get('/:id/rows', c.rows);
  r.post('/:id/cancel', c.cancel);
  r.get('/:id/error-report', c.errorReport);
}

/** Mounted at /api/v1/import-mapping-profiles. */
export function mappingProfilesRoutes(r: RouteTable, service: ImportsService): void {
  const c = importsController(service);
  r.get('/', c.listProfiles);
  r.post('/', c.createProfile);
  r.patch('/:id', c.updateProfile);
  r.delete('/:id', c.deleteProfile);
}
