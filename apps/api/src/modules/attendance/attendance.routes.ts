import type { RouteTable } from '../../routes/route-binder.ts';
import { attendanceController } from './attendance.controller.ts';
import type { AttendanceService } from './attendance.service.ts';

/** Mounted at /api/v1/attendance. Permissions come from routeRegistry. */
export function attendanceRoutes(r: RouteTable, service: AttendanceService): void {
  const c = attendanceController(service);
  r.get('/records', c.listRecords);
  r.get('/records/:employeeId/:workDate', c.recordDetail);
  r.post('/process', c.process);
  r.post('/manual-logs', c.manualLogs);
}

/** Mounted at /api/v1/me: the signed-in employee's own daily records. */
export function ownAttendanceRoutes(r: RouteTable, service: AttendanceService): void {
  r.get('/attendance', attendanceController(service).ownRecords);
}
