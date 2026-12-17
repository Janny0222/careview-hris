import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import {
  cancelImportSchema,
  createMappingProfileSchema,
  dtrMappingSchema,
  dtrProfilesQuerySchema,
  dtrTemplateQuerySchema,
  dtrUploadSchema,
  importRowsQuerySchema,
  listDtrImportsQuerySchema,
  uuidSchema,
} from '@careview/validation';
import type { Request, RequestHandler, Response } from 'express';
import { XLSX_MIME } from '../../lib/spreadsheet/index.ts';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import { parseOrThrow } from '../../utils/validate.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import type { DtrImportsService } from './imports.service.ts';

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

export function dtrImportsController(service: DtrImportsService) {
  const template: RequestHandler = async (req, res) => {
    const { format } = parseOrThrow(dtrTemplateQuerySchema, req.query);
    const { body, fileName } = await service.template(format);
    await sendXlsx(res, body, fileName);
  };

  const upload: RequestHandler = async (req, res) => {
    // Fields first: a bad range is reported even when the file is also missing.
    const input = parseOrThrow(dtrUploadSchema, { ...(req.body as object | undefined) });
    if (!req.file) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid request', [
        { path: ['file'], message: 'A file is required' },
      ]);
    }
    const result = await service.upload(
      actorId(req),
      input,
      { buffer: req.file.buffer, originalName: req.file.originalname },
      meta(req),
    );
    res.status(201).json(result);
  };

  const list: RequestHandler = async (req, res) => {
    res.json(await service.list(parseOrThrow(listDtrImportsQuerySchema, req.query)));
  };

  const get: RequestHandler = async (req, res) => {
    res.json(await service.get(idOf(req)));
  };

  const setMapping: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(dtrMappingSchema, req.body);
    res.json({ batch: await service.setMapping(actorId(req), id, input, meta(req)) });
  };

  const validate: RequestHandler = async (req, res) => {
    const id = idOf(req);
    res.status(202).json(await service.requestValidation(actorId(req), id));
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
    const stream = await service.errorReport(idOf(req), actorId(req), meta(req));
    await sendXlsx(res, stream, 'careview-dtr-import-errors.xlsx');
  };

  const preview: RequestHandler = async (req, res) => {
    res.json(await service.preview(idOf(req)));
  };

  const listProfiles: RequestHandler = async (req, res) => {
    res.json({ data: await service.listProfiles(parseOrThrow(dtrProfilesQuerySchema, req.query)) });
  };

  const createProfile: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createMappingProfileSchema, req.body);
    res.status(201).json({ profile: await service.createProfile(actorId(req), input, meta(req)) });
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
    rows,
    cancel,
    errorReport,
    preview,
    listProfiles,
    createProfile,
    deleteProfile,
  };
}
