import { ORG_KINDS, type OrgKind } from '@careview/shared';
import { z } from 'zod';

export const orgKindSchema = z.enum(ORG_KINDS);

const code = z
  .string()
  .trim()
  .min(1)
  .max(30)
  .transform((s) => s.toUpperCase());
const name = z.string().trim().min(1).max(200);
const optionalText = (max: number) => z.string().trim().min(1).max(max).nullable().optional();
const id = z.uuid().transform((s) => s.toLowerCase());
const version = z.number().int().min(1);

const createShapes = {
  branches: { code, name, address: optionalText(500), region: optionalText(100) },
  departments: { code, name, parentId: id.nullable().optional() },
  positions: {
    code,
    title: name,
    departmentId: id.nullable().optional(),
    jobLevel: optionalText(60),
  },
  'cost-centers': { code, name },
  'employment-types': { code, name, isRegular: z.boolean().optional() },
} as const satisfies Record<OrgKind, z.ZodRawShape>;

/** `POST /org/:kind` body for each kind. */
export const ORG_CREATE_SCHEMAS = {
  branches: z.strictObject(createShapes.branches),
  departments: z.strictObject(createShapes.departments),
  positions: z.strictObject(createShapes.positions),
  'cost-centers': z.strictObject(createShapes['cost-centers']),
  'employment-types': z.strictObject(createShapes['employment-types']),
} as const;

const nothingToUpdate = { message: 'Nothing to update' };
const hasChange = (v: Record<string, unknown>) => Object.keys(v).some((k) => k !== 'version');
const updateOf = <S extends z.ZodRawShape>(shape: S) =>
  z
    .strictObject({ ...z.object(shape).partial().shape, version })
    .refine(hasChange, nothingToUpdate);

/** `PATCH /org/:kind/:id` body for each kind: any field of the kind plus the stored version. */
export const ORG_UPDATE_SCHEMAS = {
  branches: updateOf(createShapes.branches),
  departments: updateOf(createShapes.departments),
  positions: updateOf(createShapes.positions),
  'cost-centers': updateOf(createShapes['cost-centers']),
  'employment-types': updateOf(createShapes['employment-types']),
} as const;

/** Loose shapes for the OpenAPI document, which cannot depend on `:kind`. */
export const orgCreateDocsSchema = z.union(Object.values(ORG_CREATE_SCHEMAS));
export const orgUpdateDocsSchema = z.looseObject({ version });

export const archiveOrgSchema = z.strictObject({
  reason: z.string().trim().min(1).max(500),
  version,
});
export type ArchiveOrgInput = z.infer<typeof archiveOrgSchema>;

const boolString = z.enum(['true', 'false']).transform((s) => s === 'true');

export const listOrgQuerySchema = z.object({
  includeArchived: boolString.optional(),
  q: z.string().trim().min(1).max(100).optional(),
});
export type ListOrgQuery = z.infer<typeof listOrgQuerySchema>;

export const orgParamsSchema = z.object({ kind: orgKindSchema, id: z.uuid().optional() });
