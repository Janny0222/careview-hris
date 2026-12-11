import {
  archiveScheduleSchema,
  createScheduleAssignmentSchema,
  createScheduleOverrideSchema,
  createScheduleSchema,
  listScheduleAssignmentsQuerySchema,
  listScheduleOverridesQuerySchema,
  listSchedulesQuerySchema,
  resolvedScheduleQuerySchema,
  updateScheduleAssignmentSchema,
  updateScheduleSchema,
  uuidSchema,
} from '@careview/validation';
import type { Request, RequestHandler } from 'express';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import { parseOrThrow } from '../../utils/validate.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import type { SchedulesService } from './schedules.service.ts';

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function actorId(req: Request): string {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth.userId;
}

const idOf = (req: Request) => parseOrThrow(uuidSchema, req.params.id);

export function schedulesController(service: SchedulesService) {
  const list: RequestHandler = async (req, res) => {
    const query = parseOrThrow(listSchedulesQuerySchema, req.query);
    res.json({ data: await service.listSchedules(query) });
  };
  const get: RequestHandler = async (req, res) => {
    res.json({ record: await service.getSchedule(idOf(req)) });
  };
  const create: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createScheduleSchema, req.body);
    res.status(201).json({ record: await service.createSchedule(input, actorId(req), meta(req)) });
  };
  const update: RequestHandler = async (req, res) => {
    const input = parseOrThrow(updateScheduleSchema, req.body);
    res.json({ record: await service.updateSchedule(idOf(req), input, actorId(req), meta(req)) });
  };
  const archive: RequestHandler = async (req, res) => {
    const input = parseOrThrow(archiveScheduleSchema, req.body);
    res.json({ record: await service.archiveSchedule(idOf(req), input, actorId(req), meta(req)) });
  };

  const listAssignments: RequestHandler = async (req, res) => {
    const query = parseOrThrow(listScheduleAssignmentsQuerySchema, req.query);
    res.json({ data: await service.listAssignments(query) });
  };
  const createAssignment: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createScheduleAssignmentSchema, req.body);
    res
      .status(201)
      .json({ record: await service.createAssignment(input, actorId(req), meta(req)) });
  };
  const updateAssignment: RequestHandler = async (req, res) => {
    const input = parseOrThrow(updateScheduleAssignmentSchema, req.body);
    res.json({
      record: await service.updateAssignment(idOf(req), input, actorId(req), meta(req)),
    });
  };
  const deleteAssignment: RequestHandler = async (req, res) => {
    await service.deleteAssignment(idOf(req), actorId(req), meta(req));
    res.status(204).end();
  };

  const listOverrides: RequestHandler = async (req, res) => {
    const query = parseOrThrow(listScheduleOverridesQuerySchema, req.query);
    res.json({ data: await service.listOverrides(query) });
  };
  const createOverride: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createScheduleOverrideSchema, req.body);
    res.status(201).json({ record: await service.createOverride(input, actorId(req), meta(req)) });
  };
  const deleteOverride: RequestHandler = async (req, res) => {
    await service.deleteOverride(idOf(req), actorId(req), meta(req));
    res.status(204).end();
  };

  const employeeCalendar: RequestHandler = async (req, res) => {
    const query = parseOrThrow(resolvedScheduleQuerySchema, req.query);
    res.json({ data: await service.employeeCalendar(idOf(req), query) });
  };
  const ownCalendar: RequestHandler = async (req, res) => {
    const query = parseOrThrow(resolvedScheduleQuerySchema, req.query);
    res.json({ data: await service.ownCalendar(actorId(req), query) });
  };

  return {
    list,
    get,
    create,
    update,
    archive,
    listAssignments,
    createAssignment,
    updateAssignment,
    deleteAssignment,
    listOverrides,
    createOverride,
    deleteOverride,
    employeeCalendar,
    ownCalendar,
  };
}
