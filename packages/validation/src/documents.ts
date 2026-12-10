import { DOCUMENT_CATEGORIES } from '@careview/shared';
import { z } from 'zod';

const title = z.string().trim().min(1).max(200);
const category = z.enum(DOCUMENT_CATEGORIES);
/** Multipart text fields arrive as strings. */
const flag = z.enum(['true', 'false']).transform((v) => v === 'true');

/** `POST /employees/:id/documents`: the multipart text fields next to the `file` part. */
export const createDocumentSchema = z.strictObject({
  title,
  category,
  employeeVisible: flag.default(false),
});
export type CreateDocumentInput = z.infer<typeof createDocumentSchema>;

/** `PATCH /employees/:id/documents/:docId` */
export const updateDocumentSchema = z
  .strictObject({
    title: title.optional(),
    category: category.optional(),
    employeeVisible: z.boolean().optional(),
    version: z.number().int().min(1),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), { message: 'Nothing to update' });
export type UpdateDocumentInput = z.infer<typeof updateDocumentSchema>;

/** `POST /employees/:id/documents/:docId/archive` */
export const archiveDocumentSchema = z.strictObject({ reason: z.string().trim().min(1).max(500) });
export type ArchiveDocumentInput = z.infer<typeof archiveDocumentSchema>;

/** `:id` + `:docId` path parameters. */
export const documentParamsSchema = z.object({ id: z.uuid(), docId: z.uuid() });
export const ownDocumentParamsSchema = z.object({ docId: z.uuid() });
