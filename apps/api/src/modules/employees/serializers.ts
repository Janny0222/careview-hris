import {
  GOV_ID_TYPES,
  type EmployeeStatus,
  type GovIdType,
  type PermissionKey,
  type SalaryType,
} from '@careview/shared';
import type {
  Assignment,
  EmployeeListRow,
  EmployeeRecord,
  OrgRef,
} from './employees.repository.ts';
import type { Row } from './effective-dating.ts';

/** A masked identifier: only the last four digits ever leave the API (reveal aside). */
export interface Masked {
  last4: string;
}

export interface EmployeeDto {
  id: string;
  employeeNo: string;
  lastName: string;
  firstName: string;
  middleName: string | null;
  suffix: string | null;
  personalEmail: string | null;
  companyEmail: string | null;
  mobile: string | null;
  emergencyContactName: string | null;
  emergencyContactRelationship: string | null;
  emergencyContactPhone: string | null;
  dateHired: string;
  regularizationDate: string | null;
  separationDate: string | null;
  status: EmployeeStatus | null;
  statusSince: string | null;
  employment: (Assignment & { validFrom: string }) | null;
  govIds: Record<GovIdType, Masked | null>;
  bankAccount: Masked | null;
  archivedAt: string | null;
  version: number;
  /** Only with `employee:read:sensitive` (or on the employee's own profile). */
  birthDate?: string | null;
  address?: string | null;
  currentSalary?: EmployeeRecord['salary'];
}

/**
 * The view an employee gets of their own record (`/me/profile`): their own pay, birth date and
 * address are visible to them; the sensitive-field rule governs viewing other employees.
 */
export const SELF_VIEW: ReadonlySet<PermissionKey> = new Set(['employee:read:sensitive']);

const masked = (last4: string | null): Masked | null => (last4 ? { last4 } : null);

export function toEmployeeDto(r: EmployeeRecord, perms: ReadonlySet<PermissionKey>): EmployeeDto {
  const dto: EmployeeDto = {
    id: r.id,
    employeeNo: r.employeeNo,
    lastName: r.lastName,
    firstName: r.firstName,
    middleName: r.middleName,
    suffix: r.suffix,
    personalEmail: r.personalEmail,
    companyEmail: r.companyEmail,
    mobile: r.mobile,
    emergencyContactName: r.emergencyContactName,
    emergencyContactRelationship: r.emergencyContactRelationship,
    emergencyContactPhone: r.emergencyContactPhone,
    dateHired: r.dateHired,
    regularizationDate: r.regularizationDate,
    separationDate: r.separationDate,
    status: r.status,
    statusSince: r.statusSince,
    employment: r.employment,
    govIds: Object.fromEntries(GOV_ID_TYPES.map((t) => [t, masked(r.govIdsLast4[t])])) as Record<
      GovIdType,
      Masked | null
    >,
    bankAccount: masked(r.bankAccountLast4),
    archivedAt: r.archivedAt ? r.archivedAt.toISOString() : null,
    version: r.version,
  };
  if (perms.has('employee:read:sensitive')) {
    dto.birthDate = r.birthDate;
    dto.address = r.address;
    dto.currentSalary = r.salary;
  }
  return dto;
}

/** "Last, First Middle Suffix" */
function displayName(r: Pick<EmployeeListRow, 'lastName' | 'firstName' | 'middleName' | 'suffix'>) {
  return `${r.lastName}, ${[r.firstName, r.middleName, r.suffix].filter(Boolean).join(' ')}`;
}

const brief = (o: OrgRef | null) => (o ? { id: o.id, code: o.code, name: o.name } : null);

/** A directory row: no personal, pay or ID data. */
export function toListRow(r: EmployeeListRow) {
  return {
    id: r.id,
    employeeNo: r.employeeNo,
    name: displayName(r),
    position: brief(r.position),
    branch: brief(r.branch),
    department: brief(r.department),
    employmentType: brief(r.employmentType),
    status: r.status,
    dateHired: r.dateHired,
    companyEmail: r.companyEmail,
  };
}
export type EmployeeListItem = ReturnType<typeof toListRow>;

export type HistoryEvent =
  | {
      type: 'HIRED';
      date: string;
      employment: Assignment | null;
      status: EmployeeStatus | null;
    }
  | { type: 'TRANSFER'; date: string; from: Assignment; to: Assignment; reason: string | null }
  | {
      type: 'STATUS';
      date: string;
      from: EmployeeStatus | null;
      to: EmployeeStatus;
      reason: string | null;
    }
  | {
      type: 'SALARY';
      date: string;
      salaryType: SalaryType;
      baseRate: string;
      isMinimumWageEarner: boolean;
      reason: string | null;
      source: string;
    };

const EVENT_ORDER: Record<HistoryEvent['type'], number> = {
  HIRED: 0,
  TRANSFER: 1,
  STATUS: 2,
  SALARY: 3,
};

function assignmentOf(row: Assignment & Row): Assignment {
  return {
    branch: row.branch,
    department: row.department,
    position: row.position,
    costCenter: row.costCenter,
    employmentType: row.employmentType,
  };
}

/**
 * The employee's timeline: the hire (first assignment and status), every later assignment and
 * status, and the salary rows when `includeSalary`. Oldest first.
 */
export function toHistoryEvents(
  dateHired: string,
  employment: (Assignment & Row)[],
  statuses: Row[],
  salaries: Row[],
  includeSalary: boolean,
): HistoryEvent[] {
  const events: HistoryEvent[] = [
    {
      type: 'HIRED',
      date: dateHired,
      employment: employment[0] ? assignmentOf(employment[0]) : null,
      status: (statuses[0]?.status ?? null) as EmployeeStatus | null,
    },
  ];
  employment.slice(1).forEach((row, i) => {
    events.push({
      type: 'TRANSFER',
      date: row.validFrom as string,
      from: assignmentOf(employment[i]!),
      to: assignmentOf(row),
      reason: (row.reason ?? null) as string | null,
    });
  });
  statuses.slice(1).forEach((row, i) => {
    events.push({
      type: 'STATUS',
      date: row.validFrom as string,
      from: statuses[i]!.status as EmployeeStatus,
      to: row.status as EmployeeStatus,
      reason: (row.reason ?? null) as string | null,
    });
  });
  if (includeSalary) {
    for (const row of salaries) {
      events.push({
        type: 'SALARY',
        date: row.validFrom as string,
        salaryType: row.salaryType as SalaryType,
        baseRate: row.baseRate as string,
        isMinimumWageEarner: row.isMinimumWageEarner as boolean,
        reason: (row.reason ?? null) as string | null,
        source: row.source as string,
      });
    }
  }
  return events.sort(
    (a, b) => a.date.localeCompare(b.date) || EVENT_ORDER[a.type] - EVENT_ORDER[b.type],
  );
}
