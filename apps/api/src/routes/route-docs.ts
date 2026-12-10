import { z, type ZodType } from 'zod';

/** OpenAPI metadata attached to every route entry; `generateOpenApi()` turns it into a path item. */
export interface RouteDocs {
  summary: string;
  /** Longer description, e.g. rules the permission key alone does not express. */
  description?: string;
  /** Overrides the derived `x-permission` text (for routes whose controller decides). */
  permissionNote?: string;
  body?: ZodType;
  query?: ZodType;
  /** Path params; when omitted, every `:name` segment is documented as a string. */
  params?: ZodType;
  /** 2xx response body; omitted for 204. Defaults to a generic object. */
  response?: ZodType;
  /** Success status code. Defaults to 200. */
  status?: 200 | 201 | 202 | 204;
}

/** Placeholder for responses that have no dedicated schema yet. */
export const genericObject = z.looseObject({});

/** `{ data: T[], meta: { page, pageSize, total } }` */
export const listEnvelope = z.object({
  data: z.array(genericObject),
  meta: z.object({ page: z.number().int(), pageSize: z.number().int(), total: z.number().int() }),
});
