import { CORRECTION_PROOF_MAX_BYTES } from '@careview/validation';
import { singleUpload } from '../../middleware/upload.ts';
import type { RouteTable } from '../../routes/route-binder.ts';
import {
  attendanceController,
  correctionsController,
  discrepancyQueueController,
} from './attendance.controller.ts';
import type { AttendanceService } from './attendance.service.ts';
import type { CorrectionsService } from './corrections.service.ts';
import type { DiscrepanciesService } from './discrepancies.service.ts';
import type { ResolutionsService } from './resolutions.service.ts';

/** Mounted at /api/v1/attendance. Permissions come from routeRegistry. */
export function attendanceRoutes(
  r: RouteTable,
  service: AttendanceService,
  queue: { discrepancies: DiscrepanciesService; resolutions: ResolutionsService },
  corrections: CorrectionsService,
): void {
  const c = attendanceController(service);
  const q = discrepancyQueueController(queue);
  const k = correctionsController(corrections);
  r.get('/records', c.listRecords);
  r.get('/records/:employeeId/:workDate', c.recordDetail);
  r.post('/process', c.process);
  r.post('/manual-logs', c.manualLogs);
  r.get('/discrepancies', q.listDiscrepancies);
  r.post('/resolutions', q.createResolution);
  r.delete('/resolutions/:id', q.deleteResolution);
  r.post('/log-voids', q.createLogVoid);
  r.delete('/log-voids/:logId', q.deleteLogVoid);
  r.get('/corrections', k.list);
  r.get('/corrections/:id', k.detail);
  r.get('/corrections/:id/proof', k.proof);
  r.post('/corrections/:id/approve', k.approve);
  r.post('/corrections/:id/reject', k.reject);
}

/**
 * Mounted at /api/v1/me: the signed-in employee's own daily records and correction requests.
 * The employee comes from the session only; a correction `:id` is always looked up together with
 * `employee_id` = the session's employee, so another employee's request is 404.
 */
export function ownAttendanceRoutes(
  r: RouteTable,
  service: AttendanceService,
  corrections: CorrectionsService,
): void {
  const k = correctionsController(corrections);
  r.get('/attendance', attendanceController(service).ownRecords);
  r.get('/attendance/current-period', attendanceController(service).ownCurrentPeriod);
  r.post('/attendance/corrections', singleUpload('proof', CORRECTION_PROOF_MAX_BYTES), k.create);
  r.get('/attendance/corrections', k.listOwn);
  r.post('/attendance/corrections/:id/cancel', k.cancel);
  r.get('/attendance/corrections/:id/proof', k.ownProof);
}
