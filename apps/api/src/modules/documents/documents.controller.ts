import { pipeline } from 'node:stream/promises';
import {
  archiveDocumentSchema,
  createDocumentSchema,
  updateDocumentSchema,
  uuidSchema,
} from '@careview/validation';
import type { Request, RequestHandler, Response } from 'express';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import { parseOrThrow } from '../../utils/validate.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import {
  toDocumentDto,
  type DocumentDownload,
  type DocumentsService,
} from './documents.service.ts';

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function actorId(req: Request): string {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth.userId;
}

const idOf = (req: Request) => parseOrThrow(uuidSchema, req.params.id);
const docIdOf = (req: Request) => parseOrThrow(uuidSchema, req.params.docId);

/** RFC 5987 `filename*` value: percent-encodes everything outside the attr-char set. */
const encodeFileName = (name: string) =>
  encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export async function sendDownload(res: Response, file: DocumentDownload): Promise<void> {
  res.status(200);
  res.setHeader('Content-Type', file.mime);
  res.setHeader(
    'Content-Disposition',
    `attachment; filename*=UTF-8''${encodeFileName(file.originalName)}`,
  );
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    await pipeline(file.stream, res);
  } catch {
    // Headers are already out: all that is left is to cut the connection.
    res.destroy();
  }
}

export function documentsController(service: DocumentsService) {
  const list: RequestHandler = async (req, res) => {
    const rows = await service.list(idOf(req));
    res.json({ data: rows.map(toDocumentDto) });
  };

  const upload: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const input = parseOrThrow(createDocumentSchema, { ...(req.body as object) });
    if (!req.file) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid request', [
        { path: ['file'], message: 'A file is required' },
      ]);
    }
    const doc = await service.upload(
      actorId(req),
      id,
      input,
      { buffer: req.file.buffer, originalName: req.file.originalname },
      meta(req),
    );
    res.status(201).json({ document: toDocumentDto(doc) });
  };

  const update: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const docId = docIdOf(req);
    const input = parseOrThrow(updateDocumentSchema, req.body);
    const doc = await service.update(actorId(req), id, docId, input, meta(req));
    res.json({ document: toDocumentDto(doc) });
  };

  const archive: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const docId = docIdOf(req);
    const input = parseOrThrow(archiveDocumentSchema, req.body);
    await service.archive(actorId(req), id, docId, input, meta(req));
    res.status(204).end();
  };

  const download: RequestHandler = async (req, res) => {
    const id = idOf(req);
    const docId = docIdOf(req);
    await sendDownload(res, await service.download(actorId(req), id, docId, meta(req)));
  };

  const listOwn: RequestHandler = async (req, res) => {
    const rows = await service.listOwn(actorId(req));
    res.json({ data: rows.map(toDocumentDto) });
  };

  const downloadOwn: RequestHandler = async (req, res) => {
    const docId = docIdOf(req);
    await sendDownload(res, await service.downloadOwn(actorId(req), docId, meta(req)));
  };

  return { list, upload, update, archive, download, listOwn, downloadOwn };
}
