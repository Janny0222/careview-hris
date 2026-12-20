import type { QueryInterface } from 'sequelize';
import * as m0001 from './0001-extensions-and-grants.ts';
import * as m0002 from './0002-identity.ts';
import * as m0003 from './0003-company-settings.ts';
import * as m0004 from './0004-jobs-progress.ts';
import * as m0005 from './0005-audit.ts';
import * as m0006 from './0006-session-scope.ts';
import * as m0007 from './0007-activation.ts';
import * as m0008 from './0008-user-activated-at.ts';
import * as m0009 from './0009-seed-company-settings.ts';
import * as m0010 from './0010-audit-prev-hash-unique.ts';
import * as m0011 from './0011-phase3-permissions-settings.ts';
import * as m0012 from './0012-organization.ts';
import * as m0013 from './0013-employees.ts';
import * as m0014 from './0014-employee-fk-indexes.ts';
import * as m0015 from './0015-files-documents.ts';
import * as m0016 from './0016-employee-imports.ts';
import * as m0017 from './0017-phase4-permissions.ts';
import * as m0018 from './0018-payroll-periods.ts';
import * as m0019 from './0019-schedules.ts';
import * as m0020 from './0020-holidays-policies.ts';
import * as m0021 from './0021-pay-rule-editors.ts';
import * as m0022 from './0022-attendance.ts';
import * as m0023 from './0023-dtr-imports.ts';
import * as m0024 from './0024-attendance-corrections.ts';
import * as m0025 from './0025-attendance-ambiguous-flag.ts';

type MigrationFn = (params: { context: QueryInterface }) => Promise<void>;

export interface MigrationModule {
  /** The source filename; this is the name recorded in `schema_migrations`, so never rename it. */
  name: string;
  up: MigrationFn;
  down: MigrationFn;
}

/**
 * Every migration, in order. Statically imported so the bundled `dist/` build carries them
 * (a filesystem glob would not). A test checks this list against the files in this folder.
 */
export const migrations: readonly MigrationModule[] = [
  { ...m0001, name: '0001-extensions-and-grants.ts' },
  { ...m0002, name: '0002-identity.ts' },
  { ...m0003, name: '0003-company-settings.ts' },
  { ...m0004, name: '0004-jobs-progress.ts' },
  { ...m0005, name: '0005-audit.ts' },
  { ...m0006, name: '0006-session-scope.ts' },
  { ...m0007, name: '0007-activation.ts' },
  { ...m0008, name: '0008-user-activated-at.ts' },
  { ...m0009, name: '0009-seed-company-settings.ts' },
  { ...m0010, name: '0010-audit-prev-hash-unique.ts' },
  { ...m0011, name: '0011-phase3-permissions-settings.ts' },
  { ...m0012, name: '0012-organization.ts' },
  { ...m0013, name: '0013-employees.ts' },
  { ...m0014, name: '0014-employee-fk-indexes.ts' },
  { ...m0015, name: '0015-files-documents.ts' },
  { ...m0016, name: '0016-employee-imports.ts' },
  { ...m0017, name: '0017-phase4-permissions.ts' },
  { ...m0018, name: '0018-payroll-periods.ts' },
  { ...m0019, name: '0019-schedules.ts' },
  { ...m0020, name: '0020-holidays-policies.ts' },
  { ...m0021, name: '0021-pay-rule-editors.ts' },
  { ...m0022, name: '0022-attendance.ts' },
  { ...m0023, name: '0023-dtr-imports.ts' },
  { ...m0024, name: '0024-attendance-corrections.ts' },
  { ...m0025, name: '0025-attendance-ambiguous-flag.ts' },
];
