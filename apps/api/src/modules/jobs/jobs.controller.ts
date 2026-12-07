import type { RequestHandler } from 'express';
import { findJobProgress } from '../../jobs/progress.ts';
import { AppError } from '../../utils/app-error.ts';
import { rbacService, type RbacService } from '../rbac/index.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function jobsController(rbac: RbacService = rbacService) {
  /** `job:read` holders and the job's creator may read it; everyone else gets 403. */
  const getJob: RequestHandler = async (req, res) => {
    if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    // pg-boss ids are lowercase uuids, so canonicalise before comparing or querying.
    const id = String(req.params.id).toLowerCase();
    const job = UUID.test(id) ? await findJobProgress(id) : null;
    if (!job) throw new AppError(404, 'NOT_FOUND', 'Job not found');
    const isCreator = job.createdBy !== null && job.createdBy === req.auth.userId;
    if (!isCreator && !(await rbac.getEffectivePermissions(req.auth.userId)).has('job:read')) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have access to this job');
    }
    const { id: jobId, queue, status, progress, message, result } = job;
    res.json({ id: jobId, queue, status, progress, message, result });
  };
  return { getJob };
}
