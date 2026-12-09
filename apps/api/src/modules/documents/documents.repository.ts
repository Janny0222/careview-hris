import type { DocumentCategory } from '@careview/shared';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import type { ScanStatus } from '../files/index.ts';

/** An employee document joined with the file it points to. */
export interface DocumentRow {
  id: string;
  employeeId: string;
  category: DocumentCategory;
  title: string;
  employeeVisible: boolean;
  fileId: string;
  version: number;
  archivedAt: Date | null;
  createdAt: Date;
  originalName: string;
  mime: string;
  /** bigint column: pg returns it as a string. */
  sizeBytes: string;
  scanStatus: ScanStatus;
}

const SELECT = `
  SELECT d.id, d.employee_id AS "employeeId", d.category, d.title,
         d.employee_visible AS "employeeVisible", d.file_id AS "fileId", d.version,
         d.archived_at AS "archivedAt", d.created_at AS "createdAt",
         f.original_name AS "originalName", f.mime, f.size_bytes AS "sizeBytes",
         f.scan_status AS "scanStatus"
    FROM employee_documents d
    JOIN files f ON f.id = d.file_id`;

export interface NewDocument {
  employeeId: string;
  category: string;
  fileId: string;
  title: string;
  employeeVisible: boolean;
  actorId: string;
}

export const documentsRepository = {
  /** Live (not archived) documents of one employee, newest first. */
  async list(employeeId: string, opts: { onlyVisible?: boolean } = {}): Promise<DocumentRow[]> {
    return sequelize.query<DocumentRow>(
      `${SELECT}
        WHERE d.employee_id = :employeeId AND d.archived_at IS NULL
          ${opts.onlyVisible ? 'AND d.employee_visible' : ''}
        ORDER BY d.created_at DESC, d.id DESC`,
      { replacements: { employeeId }, type: QueryTypes.SELECT },
    );
  },

  /** One document by id (archived ones included); `lock` takes a row lock inside `t`. */
  async find(id: string, t?: Transaction, lock = false): Promise<DocumentRow | null> {
    const rows = await sequelize.query<DocumentRow>(
      `${SELECT} WHERE d.id = :id${lock ? ' FOR UPDATE OF d' : ''}`,
      { replacements: { id }, type: QueryTypes.SELECT, ...(t && { transaction: t }) },
    );
    return rows[0] ?? null;
  },

  async insert(input: NewDocument, t: Transaction): Promise<string> {
    const rows = await sequelize.query<{ id: string }>(
      `INSERT INTO employee_documents
         (employee_id, category, file_id, title, employee_visible, uploaded_by, created_by, updated_by)
       VALUES (:employeeId, :category, :fileId, :title, :employeeVisible, :actorId, :actorId, :actorId)
       RETURNING id`,
      { replacements: { ...input }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0]!.id;
  },

  async update(
    id: string,
    patch: { title?: string; category?: string; employeeVisible?: boolean },
    actorId: string,
    t: Transaction,
  ): Promise<void> {
    await sequelize.query(
      `UPDATE employee_documents
          SET title = COALESCE(:title, title),
              category = COALESCE(:category, category),
              employee_visible = COALESCE(:employeeVisible, employee_visible),
              version = version + 1, updated_at = now(), updated_by = :actorId
        WHERE id = :id`,
      {
        replacements: {
          id,
          actorId,
          title: patch.title ?? null,
          category: patch.category ?? null,
          employeeVisible: patch.employeeVisible ?? null,
        },
        transaction: t,
      },
    );
  },

  async archive(id: string, actorId: string, t: Transaction): Promise<void> {
    await sequelize.query(
      `UPDATE employee_documents
          SET archived_at = now(), version = version + 1, updated_at = now(), updated_by = :actorId
        WHERE id = :id`,
      { replacements: { id, actorId }, transaction: t },
    );
  },
};
export type DocumentsRepository = typeof documentsRepository;
