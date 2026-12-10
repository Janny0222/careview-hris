import { singleUpload } from '../../middleware/upload.ts';
import type { RouteTable } from '../../routes/route-binder.ts';
import { documentsController } from './documents.controller.ts';
import type { DocumentsService } from './documents.service.ts';

/** Mounted at /api/v1/employees. Permissions come from routeRegistry. */
export function documentsRoutes(r: RouteTable, service: DocumentsService): void {
  const c = documentsController(service);
  r.get('/:id/documents', c.list);
  r.post('/:id/documents', singleUpload('file'), c.upload);
  r.patch('/:id/documents/:docId', c.update);
  r.post('/:id/documents/:docId/archive', c.archive);
  r.get('/:id/documents/:docId/download', c.download);
}

/** Mounted at /api/v1/me: the signed-in employee's own visible documents. */
export function ownDocumentsRoutes(r: RouteTable, service: DocumentsService): void {
  const c = documentsController(service);
  r.get('/documents', c.listOwn);
  r.get('/documents/:docId/download', c.downloadOwn);
}
