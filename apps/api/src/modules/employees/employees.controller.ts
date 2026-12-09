import type { PermissionKey } from '@careview/shared';
import {
  archiveEmployeeSchema,
  bankAccountSchema,
  createEmployeeSchema,
  employmentChangeSchema,
  listEmployeesQuerySchema,
  revealSchema,
  salaryChangeSchema,
  setGovIdsSchema,
  statusChangeSchema,
  updateEmployeeSchema,
  uuidSchema,
} from '@careview/validation';
import type { Request, RequestHandler } from 'express';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import { parseOrThrow } from '../../utils/validate.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import type { RbacService } from '../rbac/rbac.service.ts';
import type { EmployeesService } from './employees.service.ts';
import { SELF_VIEW, toEmployeeDto } from './serializers.ts';

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function actorId(req: Request): string {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth.userId;
}

const idOf = (req: Request) => parseOrThrow(uuidSchema, req.params.id);

export function employeesController(service: EmployeesService, rbac: RbacService) {
  const perms = (req: Request): Promise<ReadonlySet<PermissionKey>> =>
    rbac.getEffectivePermissions(actorId(req));

  const list: RequestHandler = async (req, res) => {
    const query = parseOrThrow(listEmployeesQuerySchema, req.query);
    res.json(await service.list(query));
  };

  const create: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createEmployeeSchema, req.body);
    const rec = await service.create(actorId(req), input, meta(req));
    res.status(201).json({ employee: toEmployeeDto(rec, await perms(req)) });
  };

  const get: RequestHandler = async (req, res) => {
    const rec = await service.get(idOf(req));
    res.json({ employee: toEmployeeDto(rec, await perms(req)) });
  };

  const update: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(updateEmployeeSchema, req.body);
    const rec = await service.update(actorId(req), id, input, meta(req));
    res.json({ employee: toEmployeeDto(rec, await perms(req)) });
  };

  const archive: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(archiveEmployeeSchema, req.body);
    const rec = await service.archive(actorId(req), id, input, meta(req));
    res.json({ employee: toEmployeeDto(rec, await perms(req)) });
  };

  /** The dated changes answer with the record and whether a row was inserted or corrected. */
  const changeEmployment: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(employmentChangeSchema, req.body);
    const { record, kind } = await service.changeEmployment(actorId(req), id, input, meta(req));
    res.json({ employee: toEmployeeDto(record, await perms(req)), kind });
  };

  const changeStatus: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(statusChangeSchema, req.body);
    const { record, kind } = await service.changeStatus(actorId(req), id, input, meta(req));
    res.json({ employee: toEmployeeDto(record, await perms(req)), kind });
  };

  const changeSalary: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(salaryChangeSchema, req.body);
    const { record, kind } = await service.changeSalary(actorId(req), id, input, meta(req));
    res.json({ employee: toEmployeeDto(record, await perms(req)), kind });
  };

  const setGovIds: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(setGovIdsSchema, req.body);
    const rec = await service.setGovIds(actorId(req), id, input, meta(req));
    res.json({ employee: toEmployeeDto(rec, await perms(req)) });
  };

  const setBankAccount: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(bankAccountSchema, req.body);
    const { record, kind } = await service.setBankAccount(actorId(req), id, input, meta(req));
    res.json({ employee: toEmployeeDto(record, await perms(req)), kind });
  };

  const reveal: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(revealSchema, req.body);
    res.json(await service.reveal(actorId(req), id, input, meta(req)));
  };

  const history: RequestHandler = async (req, res) => {
    res.json({ data: await service.history(idOf(req), await perms(req)) });
  };

  const salaryHistory: RequestHandler = async (req, res) => {
    res.json({ data: await service.salaryHistory(idOf(req)) });
  };

  const ownProfile: RequestHandler = async (req, res) => {
    const rec = await service.getOwnProfile(actorId(req));
    res.json({ employee: toEmployeeDto(rec, SELF_VIEW) });
  };

  return {
    list,
    create,
    get,
    update,
    archive,
    changeEmployment,
    changeStatus,
    changeSalary,
    setGovIds,
    setBankAccount,
    reveal,
    history,
    salaryHistory,
    ownProfile,
  };
}
