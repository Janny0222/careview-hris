import type { RouteTable } from '../../routes/route-binder.ts';
import { attendanceController, discrepancyQueueController } from './attendance.controller.ts';
import type { AttendanceService } from './attendance.service.ts';
import type { DiscrepanciesService } from './discrepancies.service.ts';
import type { ResolutionsService } from './resolutions.service.ts';

/** Mounted at /api/v1/attendance. Permissions come from routeRegistry. */
export function attendanceRoutes(
  r: RouteTable,
  service: AttendanceService,
  queue: { discrepancies: DiscrepanciesService; resolutions: ResolutionsService },
): void {
  const c = attendanceController(service);
  const q = discrepancyQueueController(queue);
  r.get('/records', c.listRecords);
  r.get('/records/:employeeId/:workDate', c.recordDetail);
  r.post('/process', c.process);
  r.post('/manual-logs', c.manualLogs);
  r.get('/discrepancies', q.listDiscrepancies);
  r.post('/resolutions', q.createResolution);
  r.delete('/resolutions/:id', q.deleteResolution);
  r.post('/log-voids', q.createLogVoid);
  r.delete('/log-voids/:logId', q.deleteLogVoid);
}

/** Mounted at /api/v1/me: the signed-in employee's own daily records. */
export function ownAttendanceRoutes(r: RouteTable, service: AttendanceService): void {
  r.get('/attendance', attendanceController(service).ownRecords);
}
