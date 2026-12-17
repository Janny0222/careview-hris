import {
  attendanceRecordParamsSchema,
  createLogVoidSchema,
  createResolutionSchema,
  listDiscrepanciesQuerySchema,
  logVoidParamsSchema,
  removalReasonSchema,
  uuidSchema,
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
import type { DiscrepanciesService } from './discrepancies.service.ts';
import type { ResolutionsService } from './resolutions.service.ts';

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

/** The discrepancy queue: its list, day resolutions and log voids. */
export function discrepancyQueueController(queue: {
  discrepancies: DiscrepanciesService;
  resolutions: ResolutionsService;
}) {
  const listDiscrepancies: RequestHandler = async (req, res) => {
    const query = parseOrThrow(listDiscrepanciesQuerySchema, req.query);
    res.json(await queue.discrepancies.list(query));
  };
  const createResolution: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createResolutionSchema, req.body);
    res.status(201).json(await queue.resolutions.create(input, actorId(req), meta(req)));
  };
  const deleteResolution: RequestHandler = async (req, res) => {
    const id = parseOrThrow(uuidSchema, req.params.id);
    const { reason } = parseOrThrow(removalReasonSchema, req.body ?? {});
    res.json(await queue.resolutions.remove(id, reason, actorId(req), meta(req)));
  };
  const createLogVoid: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createLogVoidSchema, req.body);
    res.status(201).json(await queue.resolutions.voidLog(input, actorId(req), meta(req)));
  };
  const deleteLogVoid: RequestHandler = async (req, res) => {
    const { logId } = parseOrThrow(logVoidParamsSchema, req.params);
    const { reason } = parseOrThrow(removalReasonSchema, req.body ?? {});
    res.json(await queue.resolutions.unvoidLog(logId, reason, actorId(req), meta(req)));
  };
  return { listDiscrepancies, createResolution, deleteResolution, createLogVoid, deleteLogVoid };
}
