import type { OrgKind } from '@careview/shared';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { escapeLike } from '../users/users.repository.ts';

/** One organization table: its DB name, the column holding the display name, and its fields. */
interface KindConfig {
  table: string;
  nameCol: 'name' | 'title';
  /** DTO key -> column, for the fields beyond code and name. */
  fields: Record<string, string>;
  hasCompany: boolean;
}

export const KIND_CONFIG: Record<OrgKind, KindConfig> = {
  branches: {
    table: 'branches',
    nameCol: 'name',
    fields: { address: 'address', region: 'region' },
    hasCompany: true,
  },
  departments: {
    table: 'departments',
    nameCol: 'name',
    fields: { parentId: 'parent_id' },
    hasCompany: true,
  },
  positions: {
    table: 'positions',
    nameCol: 'title',
    fields: { departmentId: 'department_id', jobLevel: 'job_level' },
    hasCompany: false,
  },
  'cost-centers': { table: 'cost_centers', nameCol: 'name', fields: {}, hasCompany: false },
  'employment-types': {
    table: 'employment_types',
    nameCol: 'name',
    fields: { isRegular: 'is_regular' },
    hasCompany: false,
  },
};

type Row = Record<string, unknown>;

/** An organization record as the API returns it. Positions carry `title` where the rest carry `name`. */
export interface OrgDto {
  id: string;
  code: string;
  archivedAt: string | null;
  version: number;
  [field: string]: unknown;
}

const tx = (transaction?: Transaction) => (transaction ? { transaction } : {});

function selectList(cfg: KindConfig): string {
  const extra = Object.entries(cfg.fields).map(([key, col]) => `${col} AS "${key}"`);
  return ['id', 'code', cfg.nameCol, ...extra, 'archived_at AS "archivedAt"', 'version'].join(', ');
}

function toDto(row: Row): OrgDto {
  const archivedAt = row.archivedAt as Date | null;
  return { ...row, archivedAt: archivedAt ? archivedAt.toISOString() : null } as OrgDto;
}

export const organizationRepository = {
  async list(
    kind: OrgKind,
    opts: { includeArchived: boolean; q?: string | undefined },
  ): Promise<OrgDto[]> {
    const cfg = KIND_CONFIG[kind];
    const where: string[] = [];
    const replacements: Record<string, unknown> = {};
    if (!opts.includeArchived) where.push('archived_at IS NULL');
    if (opts.q !== undefined) {
      where.push(`(code ILIKE :q ESCAPE '!' OR ${cfg.nameCol} ILIKE :q ESCAPE '!')`);
      replacements.q = `%${escapeLike(opts.q)}%`;
    }
    const rows = await sequelize.query<Row>(
      `SELECT ${selectList(cfg)} FROM ${cfg.table}
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY upper(code), id`,
      { replacements, type: QueryTypes.SELECT },
    );
    return rows.map(toDto);
  },

  /** Row-locks the record for the rest of the transaction. */
  async lock(kind: OrgKind, id: string, transaction: Transaction): Promise<OrgDto | null> {
    const cfg = KIND_CONFIG[kind];
    const rows = await sequelize.query<Row>(
      `SELECT ${selectList(cfg)} FROM ${cfg.table} WHERE id = :id FOR UPDATE`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    return rows[0] ? toDto(rows[0]) : null;
  },

  /** `values` is keyed by DTO field (`name` and `code` included); unknown keys are ignored. */
  async insert(
    kind: OrgKind,
    values: Record<string, unknown>,
    actorId: string,
    transaction: Transaction,
  ): Promise<OrgDto> {
    const cfg = KIND_CONFIG[kind];
    const cols: string[] = ['code', cfg.nameCol];
    const params: string[] = [':code', ':nameValue'];
    const replacements: Record<string, unknown> = {
      code: values.code,
      nameValue: values[cfg.nameCol],
      actorId,
    };
    for (const [key, col] of Object.entries(cfg.fields)) {
      if (values[key] === undefined) continue;
      cols.push(col);
      params.push(`:f_${key}`);
      replacements[`f_${key}`] = values[key];
    }
    if (cfg.hasCompany) {
      cols.push('company_id');
      params.push('(SELECT id FROM companies ORDER BY created_at, id LIMIT 1)');
    }
    cols.push('created_by', 'updated_by');
    params.push(':actorId', ':actorId');
    const rows = await sequelize.query<Row>(
      `INSERT INTO ${cfg.table} (${cols.join(', ')}) VALUES (${params.join(', ')})
       RETURNING ${selectList(cfg)}`,
      { replacements, type: QueryTypes.SELECT, transaction },
    );
    return toDto(rows[0]!);
  },

  /** Conditional update: null when the stored version is not `version`. */
  async update(
    kind: OrgKind,
    id: string,
    version: number,
    changes: Record<string, unknown>,
    actorId: string,
    transaction: Transaction,
  ): Promise<OrgDto | null> {
    const cfg = KIND_CONFIG[kind];
    const columns: Record<string, string> = {
      code: 'code',
      [cfg.nameCol]: cfg.nameCol,
      ...cfg.fields,
    };
    const sets: string[] = [];
    const replacements: Record<string, unknown> = { id, version, actorId };
    for (const [key, value] of Object.entries(changes)) {
      const col = columns[key];
      if (col === undefined) continue;
      sets.push(`${col} = :f_${key}`);
      replacements[`f_${key}`] = value;
    }
    const rows = await sequelize.query<Row>(
      `UPDATE ${cfg.table}
       SET ${[...sets, 'version = version + 1', 'updated_by = :actorId', 'updated_at = now()'].join(', ')}
       WHERE id = :id AND version = :version RETURNING ${selectList(cfg)}`,
      { replacements, type: QueryTypes.SELECT, transaction },
    );
    return rows[0] ? toDto(rows[0]) : null;
  },

  async archive(
    kind: OrgKind,
    id: string,
    version: number,
    actorId: string,
    transaction: Transaction,
  ): Promise<OrgDto | null> {
    const cfg = KIND_CONFIG[kind];
    const rows = await sequelize.query<Row>(
      `UPDATE ${cfg.table}
       SET archived_at = now(), version = version + 1, updated_by = :actorId, updated_at = now()
       WHERE id = :id AND version = :version AND archived_at IS NULL
       RETURNING ${selectList(cfg)}`,
      { replacements: { id, version, actorId }, type: QueryTypes.SELECT, transaction },
    );
    return rows[0] ? toDto(rows[0]) : null;
  },

  /** The id of the live record whose code or name equals `value` (case-insensitive). Code wins. */
  async resolveRef(
    kind: OrgKind,
    value: string,
    transaction?: Transaction,
  ): Promise<string | null> {
    const cfg = KIND_CONFIG[kind];
    const rows = await sequelize.query<{ id: string }>(
      `SELECT id FROM ${cfg.table}
       WHERE archived_at IS NULL AND (upper(code) = upper(:v) OR upper(${cfg.nameCol}) = upper(:v))
       ORDER BY (upper(code) = upper(:v)) DESC, id LIMIT 1`,
      { replacements: { v: value.trim() }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows[0]?.id ?? null;
  },

  /** Every live record whose code or name equals `value` (case-insensitive), flagged by code match. */
  async lookupRef(
    kind: OrgKind,
    value: string,
    transaction?: Transaction,
  ): Promise<{ id: string; byCode: boolean }[]> {
    const cfg = KIND_CONFIG[kind];
    const rows = await sequelize.query<{ id: string; by_code: boolean }>(
      `SELECT id, (upper(code) = upper(:v)) AS by_code FROM ${cfg.table}
       WHERE archived_at IS NULL AND (upper(code) = upper(:v) OR upper(${cfg.nameCol}) = upper(:v))
       ORDER BY id LIMIT 5`,
      { replacements: { v: value.trim() }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows.map((r) => ({ id: r.id, byCode: r.by_code }));
  },
};
export type OrganizationRepository = typeof organizationRepository;
