import type { RouteTable } from '../../routes/route-binder.ts';
import { jobsController } from './jobs.controller.ts';

/** Mounted at /api/v1/jobs. The registry entry is `permission: null`; the controller decides. */
export function jobsRoutes(r: RouteTable): void {
  r.get('/:id', jobsController().getJob);
}
