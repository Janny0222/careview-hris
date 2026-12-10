import { pipeline } from 'node:stream/promises';
import {
  cancelImportSchema,
  confirmImportSchema,
  createMappingProfileSchema,
  importMappingSchema,
  importRowsQuerySchema,
  listImportsQuerySchema,
  updateMappingProfileSchema,
  uuidSchema,
} from '@careview/validation';
import type { Request, RequestHandler, Response } from 'express';
import type { Readable } from 'node:stream';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import { parseOrThrow } from '../../utils/validate.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { XLSX_MIME, type ImportsService } from './imports.service.ts';

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function actorId(req: Request): string {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth.userId;
}

const idOf = (req: Request) => parseOrThrow(uuidSchema, req.params.id);

async function sendXlsx(res: Response, body: Readable | Buffer, fileName: string): Promise<void> {
  res.status(200);
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (Buffer.isBuffer(body)) {
    res.end(body);
    return;
  }
  try {
    await pipeline(body, res);
  } catch {
    // Headers are already out: all that is left is to cut the connection.
    res.destroy();
  }
}

export function importsController(service: ImportsService) {
  const template: RequestHandler = async (_req, res) => {
    await sendXlsx(res, await service.template(), 'careview-employee-template.xlsx');
  };

  const upload: RequestHandler = async (req, res) => {
    if (!req.file) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid request', [
        { path: ['file'], message: 'A file is required' },
      ]);
    }
    const result = await service.upload(
      actorId(req),
      { buffer: req.file.buffer, originalName: req.file.originalname },
      meta(req),
    );
    res.status(201).json(result);
  };

  const list: RequestHandler = async (req, res) => {
    res.json(await service.list(parseOrThrow(listImportsQuerySchema, req.query)));
  };

  const get: RequestHandler = async (req, res) => {
    res.json({ batch: await service.get(idOf(req)) });
  };

  const setMapping: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(importMappingSchema, req.body);
    res.json({ batch: await service.setMapping(actorId(req), id, input, meta(req)) });
  };

  const validate: RequestHandler = async (req, res) => {
    const id = idOf(req);
    res.status(202).json(await service.requestValidation(actorId(req), id));
  };

  const confirm: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(confirmImportSchema, req.body);
    res.status(202).json(await service.confirm(actorId(req), id, input, meta(req)));
  };

  const rows: RequestHandler = async (req, res) => {
    const id = idOf(req);
    res.json(await service.rows(id, parseOrThrow(importRowsQuerySchema, req.query)));
  };

  const cancel: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(cancelImportSchema, req.body ?? {});
    res.json({ batch: await service.cancel(actorId(req), id, input, meta(req)) });
  };

  const errorReport: RequestHandler = async (req, res) => {
    const file = await service.errorReport(idOf(req), actorId(req), meta(req));
    await sendXlsx(res, file.stream, 'careview-import-errors.xlsx');
  };

  const listProfiles: RequestHandler = async (_req, res) => {
    res.json({ data: await service.listProfiles() });
  };

  const createProfile: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createMappingProfileSchema, req.body);
    res.status(201).json({ profile: await service.createProfile(actorId(req), input, meta(req)) });
  };

  const updateProfile: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(updateMappingProfileSchema, req.body);
    res.json({ profile: await service.updateProfile(actorId(req), id, input, meta(req)) });
  };

  const deleteProfile: RequestHandler = async (req, res) => {
    await service.deleteProfile(actorId(req), idOf(req), meta(req));
    res.status(204).end();
  };

  return {
    template,
    upload,
    list,
    get,
    setMapping,
    validate,
    confirm,
    rows,
    cancel,
    errorReport,
    listProfiles,
    createProfile,
    updateProfile,
    deleteProfile,
  };
}
