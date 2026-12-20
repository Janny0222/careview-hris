import { createHash } from 'node:crypto';
import type { EmployeeStatus, OrgKind } from '@careview/shared';
import { createEmployeeSchema } from '@careview/validation';
import { QueryTypes, type Transaction } from 'sequelize';
import { DTR_FIXTURE_EMPLOYEES } from '../../../tests/fixtures/dtr-contract.ts';
import {
  FIXTURE_BASELINE_EMPLOYEES,
  FIXTURE_ORG_CODES,
  FIXTURE_UNKNOWN_DEPARTMENT,
} from '../../../tests/fixtures/employee-import-contract.ts';
import { newStorageKey, storage } from '../../integrations/storage/index.ts';
import type { RequestMeta } from '../../modules/auth/auth.service.ts';
import { createDocumentsService } from '../../modules/documents/documents.service.ts';
import { employeesService } from '../../modules/employees/employees.service.ts';
import { File } from '../../modules/files/files.models.ts';
import { filesService, type FilesService } from '../../modules/files/files.service.ts';
import { organizationService } from '../../modules/organization/organization.service.ts';
import { sequelize } from '../sequelize.ts';
import { syntheticPdf } from './synthetic-pdf.ts';

/**
 * Synthetic demo organization, employees and one employee-visible document. Everything here is
 * fictional. The org codes and baseline employees 0901-0905 are the import fixture contract
 * (`tests/fixtures/employee-import-contract.ts`), so the synthetic import files behave as their
 * tests expect against the demo database. Writes go through the services, so each one is
 * audited; existing records are left alone, which keeps the seed idempotent.
 */

const META: RequestMeta = { ip: '127.0.0.1', userAgent: 'demo-seed', correlationId: 'demo-seed' };

type OrgSpec = { kind: OrgKind; code: string; name: string; extra?: Record<string, unknown> };

const ORG_NAMES: Record<string, string> = {
  'BR-A': 'Branch A',
  'BR-B': 'Branch B',
  'DEP-ADM': 'Administration',
  'DEP-OPS': 'Operations',
  'DEP-FIN': 'Finance',
  ACC: 'Accountant',
  HRO: 'HR Officer',
  SUP: 'Supervisor',
  'CC-100': 'Cost center 100',
  'CC-200': 'Cost center 200',
  // Distinct from the migration's REGULAR/PROBATIONARY/CONTRACTUAL names, so an import by name
  // is never ambiguous.
  REG: 'Regular (demo)',
  PRO: 'Probationary (demo)',
  CON: 'Contractual (demo)',
};

const KIND_OF: Record<keyof typeof FIXTURE_ORG_CODES, OrgKind> = {
  branches: 'branches',
  departments: 'departments',
  positions: 'positions',
  costCenters: 'cost-centers',
  employmentTypes: 'employment-types',
};

function orgSpecs(): OrgSpec[] {
  return Object.entries(FIXTURE_ORG_CODES).flatMap(([group, codes]) =>
    codes.map((code) => {
      const kind = KIND_OF[group as keyof typeof FIXTURE_ORG_CODES];
      const name = ORG_NAMES[code] ?? code;
      const extra = kind === 'employment-types' ? { isRegular: code === 'REG' } : {};
      return { kind, code, name, extra };
    }),
  );
}

/** Upserts the org records by code; returns their ids by code. */
async function seedOrg(actorId: string): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const spec of orgSpecs()) {
    const found = await organizationService.resolveRefStrict(spec.kind, spec.code);
    if (found.status === 'found') {
      ids[spec.code] = found.id;
      continue;
    }
    const nameKey = spec.kind === 'positions' ? 'title' : 'name';
    const created = await organizationService.create(
      spec.kind,
      { code: spec.code, [nameKey]: spec.name, ...spec.extra },
      actorId,
      META,
    );
    ids[spec.code] = created.id;
  }
  // The fixture's "unknown department" row relies on this code never existing.
  const unknown = await organizationService.resolveRefStrict(
    'departments',
    FIXTURE_UNKNOWN_DEPARTMENT,
  );
  if (unknown.status !== 'unknown') {
    throw new Error(`department ${FIXTURE_UNKNOWN_DEPARTMENT} must not exist in the demo data`);
  }
  return ids;
}

interface DemoEmployee {
  employeeNo: string;
  lastName: string;
  firstName: string;
  dateHired: string;
  branch: string;
  department: string;
  position: string;
  type: string;
  status: EmployeeStatus;
  baseRate: string;
  companyEmail?: string;
  govIds?: { sss?: string; philhealth?: string; pagibig?: string; tin?: string };
}

/** A fixed list of fictional people (no real employee data). */
const DEMO_PEOPLE: ReadonlyArray<[lastName: string, firstName: string]> = [
  ['Dela Cruz', 'Juan'],
  ['Santos', 'Maria'],
  ['Reyes', 'Jose'],
  ['Garcia', 'Ana'],
  ['Mendoza', 'Paolo'],
  ['Torres', 'Liza'],
  ['Villanueva', 'Mark'],
  ['Ramos', 'Grace'],
  ['Navarro', 'Carlo'],
  ['Aquino', 'Bea'],
  ['Castillo', 'Miguel'],
  ['Flores', 'Joy'],
];

/**
 * D0001-D0012. Synthetic gov IDs: SSS `33…`, PhilHealth `12…`, Pag-IBIG `21…`, TIN `100…`. None
 * starts with `99` (the fixture's new rows) or equals baseline 0905's SSS.
 */
function demoEmployees(): DemoEmployee[] {
  const branches = FIXTURE_ORG_CODES.branches;
  const departments = FIXTURE_ORG_CODES.departments;
  const positions = FIXTURE_ORG_CODES.positions;
  return DEMO_PEOPLE.map(([lastName, firstName], i) => {
    const n = i + 1;
    const local = `${firstName}.${lastName}`.toLowerCase().replace(/\s+/g, '');
    return {
      employeeNo: `D${String(n).padStart(4, '0')}`,
      lastName,
      firstName,
      dateHired: `${2019 + (i % 6)}-${String((i % 12) + 1).padStart(2, '0')}-01`,
      branch: branches[i % branches.length]!,
      department: departments[i % departments.length]!,
      position: positions[i % positions.length]!,
      type: n === 12 ? 'PRO' : 'REG',
      status: n === 11 ? 'ON_LEAVE' : 'ACTIVE',
      baseRate: `${18000 + n * 1500}.00`,
      companyEmail: `${local}@demo.careview.test`,
      govIds: {
        sss: `33${String(n).padStart(8, '0')}`,
        philhealth: `12${String(n).padStart(10, '0')}`,
        pagibig: `21${String(n).padStart(10, '0')}`,
        tin: `100${String(n).padStart(6, '0')}`,
      },
    };
  });
}

/** 0901-0905 exactly as the import fixture contract describes them. */
function baselineEmployees(): DemoEmployee[] {
  return FIXTURE_BASELINE_EMPLOYEES.map((e, i) => ({
    employeeNo: e.employeeNo,
    lastName: `Baseline${i + 1}`,
    firstName: 'Sample',
    dateHired: e.salaryValidFrom,
    branch: 'BR-A',
    department: 'DEP-ADM',
    position: e.employeeNo === '0904' ? 'HRO' : 'SUP',
    type: 'REG',
    status: 'ACTIVE',
    baseRate: e.baseRate,
    ...('sss' in e && { govIds: { sss: e.sss } }),
  }));
}

/**
 * 0906: the synthetic separated employee of the DTR fixture contract (`dtr-contract.ts`). Created
 * ACTIVE from the hire date, then moved to RESIGNED from its status effective date, so the DTR
 * fixture's logs after the last working day are `EMPLOYEE_SEPARATED`.
 */
function separatedEmployee() {
  const spec = DTR_FIXTURE_EMPLOYEES.find((e) => 'status' in e);
  if (!spec || !('status' in spec)) throw new Error('the DTR contract has no separated employee');
  const employee: DemoEmployee = {
    employeeNo: spec.employeeNo,
    lastName: 'Separated1',
    firstName: 'Sample',
    dateHired: spec.hired,
    branch: 'BR-A',
    department: 'DEP-ADM',
    position: 'SUP',
    type: 'REG',
    status: 'ACTIVE',
    baseRate: '22000.00',
  };
  return { employee, status: spec.status, effective: spec.statusEffectiveDate };
}

async function employeeIdByNo(employeeNo: string): Promise<string | null> {
  const rows = await sequelize.query<{ id: string }>(
    'SELECT id FROM employees WHERE employee_no = :employeeNo',
    { replacements: { employeeNo }, type: QueryTypes.SELECT },
  );
  return rows[0]?.id ?? null;
}

/** Creates the missing employees; returns all their ids by employee number. */
async function seedEmployees(
  actorId: string,
  org: Record<string, string>,
): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  const separated = separatedEmployee();
  for (const e of [...demoEmployees(), ...baselineEmployees(), separated.employee]) {
    const existing = await employeeIdByNo(e.employeeNo);
    if (existing) {
      ids[e.employeeNo] = existing;
      continue;
    }
    // Parsed exactly as the API parses a create, so the seed cannot write what the API rejects.
    const input = createEmployeeSchema.parse({
      employeeNo: e.employeeNo,
      lastName: e.lastName,
      firstName: e.firstName,
      ...(e.companyEmail && { companyEmail: e.companyEmail }),
      dateHired: e.dateHired,
      employment: {
        branchId: org[e.branch],
        departmentId: org[e.department],
        positionId: org[e.position],
        employmentTypeId: org[e.type],
      },
      status: e.status,
      salary: { salaryType: 'MONTHLY', baseRate: e.baseRate, isMinimumWageEarner: false },
      ...(e.govIds && { govIds: e.govIds }),
    });
    const created = await employeesService.create(actorId, input, META);
    ids[e.employeeNo] = created.id;
    if (e.employeeNo === separated.employee.employeeNo) {
      await employeesService.changeStatus(
        actorId,
        created.id,
        {
          status: separated.status,
          validFrom: separated.effective,
          reason: 'Synthetic separation for the DTR fixture (demo data)',
        },
        META,
      );
    }
  }
  return ids;
}

/**
 * The files service for seed documents: the blob and its row are written as already scanned
 * (`CLEAN`) and no scan job is queued. Seed-only; the demo seed refuses production.
 */
const seedCleanFiles: FilesService = {
  ...filesService,
  async store(input, t: Transaction) {
    const key = newStorageKey(input.prefix, new Date());
    await storage.put(key, input.buffer);
    return File.create(
      {
        storageKey: key,
        originalName: input.originalName,
        mime: input.mime,
        sizeBytes: input.buffer.length,
        sha256: createHash('sha256').update(input.buffer).digest('hex'),
        scanStatus: 'CLEAN',
        scannedAt: new Date(),
        retentionUntil: input.retentionUntil ?? null,
        uploadedBy: input.uploadedBy,
        createdBy: input.uploadedBy,
        updatedBy: input.uploadedBy,
      },
      { transaction: t },
    );
  },
};

export const DEMO_DOCUMENT_TITLE = 'Employment contract (sample)';

/** One employee-visible synthetic PDF on the employee, unless a live one with the title exists. */
async function seedDocument(actorId: string, employeeId: string): Promise<void> {
  const documents = createDocumentsService({ files: seedCleanFiles });
  const existing = await documents.list(employeeId);
  if (existing.some((d) => d.title === DEMO_DOCUMENT_TITLE)) return;
  await documents.upload(
    actorId,
    employeeId,
    { title: DEMO_DOCUMENT_TITLE, category: 'CONTRACT', employeeVisible: true },
    {
      originalName: 'employment-contract-sample.pdf',
      buffer: syntheticPdf([
        'Careview HRIS demo document',
        'Synthetic sample employment contract. Not a real document.',
      ]),
    },
    META,
  );
}

export interface DemoEmployeesResult {
  employees: number;
  linkedEmployeeId: string;
  /** Every seeded employee's id by employee number (D0001-D0012, 0901-0906). */
  ids: Record<string, string>;
}

/**
 * Seeds the org records, D0001-D0012, the import baseline 0901-0905, the separated 0906 and D0001's document, all
 * as `actorId`. Returns the employee that the demo EMPLOYEE account is to be linked to (D0001).
 */
export async function seedDemoEmployees(actorId: string): Promise<DemoEmployeesResult> {
  const org = await seedOrg(actorId);
  const ids = await seedEmployees(actorId, org);
  const linked = ids.D0001!;
  await seedDocument(actorId, linked);
  return { employees: Object.keys(ids).length, linkedEmployeeId: linked, ids };
}
