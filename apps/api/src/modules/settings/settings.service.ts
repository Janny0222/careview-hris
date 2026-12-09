import type { UpdateCompanyInput } from '@careview/validation';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { decrypt, encrypt, last4 } from '../../utils/crypto.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import {
  settingsRepository,
  type CompanyChanges,
  type CompanyRow,
  type SettingsRepository,
} from './settings.repository.ts';

/** The company as the API returns it: the TIN is never present, only its last four digits. */
export interface CompanyDto {
  id: string;
  legalName: string;
  tradeName: string | null;
  address: string | null;
  tinLast4: string | null;
  sssEmployerNo: string | null;
  philhealthEmployerNo: string | null;
  pagibigEmployerNo: string | null;
  rdoCode: string | null;
  version: number;
}

export interface SettingDto {
  key: string;
  value: unknown;
  version: number;
}

const staleVersion = (what: string) =>
  new AppError(
    409,
    'VERSION_CONFLICT',
    `The ${what} was changed by someone else; reload and try again`,
  );

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);

export function toCompanyDto(row: CompanyRow): CompanyDto {
  return {
    id: row.id,
    legalName: row.legal_name,
    tradeName: row.trade_name,
    address: row.address,
    tinLast4: row.tin_enc ? last4(decrypt(row.tin_enc)) : null,
    sssEmployerNo: row.sss_employer_no,
    philhealthEmployerNo: row.philhealth_employer_no,
    pagibigEmployerNo: row.pagibig_employer_no,
    rdoCode: row.rdo_code,
    version: row.version,
  };
}

/**
 * The audit view of a company. The audit redactor masks keys matching `tin`, `sss`, ..., which
 * would also mask `tinLast4`, so the last four digits go under `taxIdLast4`. The TIN itself is
 * never part of it; the redactor still masks the employer numbers.
 */
function auditView(row: CompanyRow) {
  const { tinLast4, ...rest } = toCompanyDto(row);
  return { ...rest, taxIdLast4: tinLast4 };
}

export function createSettingsService(
  repo: SettingsRepository = settingsRepository,
  audit: AuditService = auditService,
) {
  return {
    async getCompany(): Promise<CompanyDto> {
      const row = await repo.getCompany();
      if (!row) throw notFound('Company');
      return toCompanyDto(row);
    },

    async updateCompany(
      actorId: string,
      input: UpdateCompanyInput,
      meta: RequestMeta,
    ): Promise<CompanyDto> {
      const { version, tin, ...f } = input;
      const changes: CompanyChanges = {};
      if (f.legalName !== undefined) changes.legal_name = f.legalName;
      if (f.tradeName !== undefined) changes.trade_name = f.tradeName;
      if (f.address !== undefined) changes.address = f.address;
      if (f.sssEmployerNo !== undefined) changes.sss_employer_no = f.sssEmployerNo;
      if (f.philhealthEmployerNo !== undefined) {
        changes.philhealth_employer_no = f.philhealthEmployerNo;
      }
      if (f.pagibigEmployerNo !== undefined) changes.pagibig_employer_no = f.pagibigEmployerNo;
      if (f.rdoCode !== undefined) changes.rdo_code = f.rdoCode;
      if (tin !== undefined) changes.tin_enc = tin === null ? null : encrypt(tin);

      const updated = await sequelize.transaction(async (transaction) => {
        const before = await repo.getCompany(transaction, true);
        if (!before) throw notFound('Company');
        const after = await repo.updateCompany(before.id, version, changes, actorId, transaction);
        if (!after) throw staleVersion('company profile');
        await audit.record(
          {
            action: 'company.updated',
            resourceType: 'company',
            resourceId: after.id,
            actorUserId: actorId,
            actorIp: meta.ip,
            correlationId: meta.correlationId,
            before: auditView(before),
            after: auditView(after),
          },
          { transaction },
        );
        return after;
      });
      return toCompanyDto(updated);
    },

    async listSettings(): Promise<SettingDto[]> {
      return repo.listSettings();
    },

    async updateSetting(
      actorId: string,
      key: string,
      value: unknown,
      version: number,
      meta: RequestMeta,
    ): Promise<SettingDto> {
      return sequelize.transaction(async (transaction) => {
        const before = await repo.getSetting(key, transaction);
        if (!before) throw notFound('Setting');
        const after = await repo.updateSetting(key, version, value, actorId, transaction);
        if (!after) throw staleVersion('setting');
        // `{ key, value }` rather than `{ settings: ... }`: the redactor would mask that whole key.
        await audit.record(
          {
            action: 'settings.updated',
            resourceType: 'setting',
            resourceId: key,
            actorUserId: actorId,
            actorIp: meta.ip,
            correlationId: meta.correlationId,
            before: { key, value: before.value },
            after: { key, value: after.value },
          },
          { transaction },
        );
        return after;
      });
    },
  };
}
export type SettingsService = ReturnType<typeof createSettingsService>;
export const settingsService = createSettingsService();
