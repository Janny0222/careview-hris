import { singleUpload } from '../../middleware/upload.ts';
import type { RouteTable } from '../../routes/route-binder.ts';
import { dtrImportsController } from './imports.controller.ts';
import type { DtrImportsService } from './imports.service.ts';

/** Mounted at /api/v1/attendance-imports. Permissions come from routeRegistry. */
export function dtrImportsRoutes(r: RouteTable, service: DtrImportsService): void {
  const c = dtrImportsController(service);
  // Static paths before `/:id` (F39).
  r.get('/template', c.template);
  r.get('/mapping-profiles', c.listProfiles);
  r.post('/mapping-profiles', c.createProfile);
  r.delete('/mapping-profiles/:id', c.deleteProfile);
  r.get('/', c.list);
  r.post('/', singleUpload('file'), c.upload);
  r.get('/:id', c.get);
  r.put('/:id/mapping', c.setMapping);
  r.post('/:id/validate', c.validate);
  r.get('/:id/rows', c.rows);
  r.post('/:id/cancel', c.cancel);
  r.get('/:id/error-report', c.errorReport);
  r.get('/:id/preview', c.preview);
  r.post('/:id/confirm', c.confirm);
}

/** Mounted at /api/v1/attendance/unmatched-logs: imported logs whose employee was unknown. */
export function unmatchedLogsRoutes(r: RouteTable, service: DtrImportsService): void {
  const c = dtrImportsController(service);
  r.get('/', c.unmatchedLogs);
  r.post('/relink', c.relink);
}
