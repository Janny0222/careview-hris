import {
  attendanceRecordParamsSchema,
  listAttendanceRecordsQuerySchema,
  manualLogsSchema,
  ownAttendanceQuerySchema,
  processAttendanceSchema,
} from '@careview/validation';
import type { Request, RequestHandler } from 'express';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import { parseOrThrow } from '../../utils/validate.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import type { AttendanceService } from './attendance.service.ts';

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function actorId(req: Request): string {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth.userId;
}

export function attendanceController(service: AttendanceService) {
  const listRecords: RequestHandler = async (req, res) => {
    const query = parseOrThrow(listAttendanceRecordsQuerySchema, req.query);
    res.json(await service.listRecords(query));
  };
  const recordDetail: RequestHandler = async (req, res) => {
    const { employeeId, workDate } = parseOrThrow(attendanceRecordParamsSchema, req.params);
    res.json(await service.recordDetail(employeeId, workDate));
  };
  const process: RequestHandler = async (req, res) => {
    const input = parseOrThrow(processAttendanceSchema, req.body);
    res.status(202).json(await service.process(input, actorId(req)));
  };
  const manualLogs: RequestHandler = async (req, res) => {
    const input = parseOrThrow(manualLogsSchema, req.body);
    res.status(201).json(await service.manualEntry(input, actorId(req), meta(req)));
  };
  const ownRecords: RequestHandler = async (req, res) => {
    const query = parseOrThrow(ownAttendanceQuerySchema, req.query);
    res.json({ data: await service.ownRecords(actorId(req), query) });
  };
  return { listRecords, recordDetail, process, manualLogs, ownRecords };
}
