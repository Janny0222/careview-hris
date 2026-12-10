import type { DocumentDto, EmployeeDto, EmployeeListItem } from './api';

// Synthetic people only.

export const BRANCH = {
  id: '0190a0b0-0000-7000-8000-0000000000b1',
  code: 'HQ',
  name: 'Head Office',
};
export const DEPARTMENT = {
  id: '0190a0b0-0000-7000-8000-0000000000d1',
  code: 'OPS',
  name: 'Operations',
};
export const POSITION = { id: '0190a0b0-0000-7000-8000-0000000000a1', code: 'CLK', name: 'Clerk' };
export const EMP_TYPE = {
  id: '0190a0b0-0000-7000-8000-0000000000e1',
  code: 'REG',
  name: 'Regular',
};

export const ROW: EmployeeListItem = {
  id: '0190a0b0-0000-7000-8000-0000000000f7',
  employeeNo: '0007',
  name: 'Santos, Maria Lopez',
  position: POSITION,
  branch: BRANCH,
  department: DEPARTMENT,
  employmentType: EMP_TYPE,
  status: 'ACTIVE',
  dateHired: '2024-03-04',
  companyEmail: null,
};

export const EMPLOYEE: EmployeeDto = {
  id: ROW.id,
  employeeNo: '0007',
  lastName: 'Santos',
  firstName: 'Maria',
  middleName: 'Lopez',
  suffix: null,
  personalEmail: null,
  companyEmail: 'maria.santos@example.test',
  mobile: null,
  emergencyContactName: null,
  emergencyContactRelationship: null,
  emergencyContactPhone: null,
  dateHired: '2024-03-04',
  regularizationDate: null,
  separationDate: null,
  status: 'ACTIVE',
  statusSince: '2024-03-04',
  employment: {
    branch: BRANCH,
    department: DEPARTMENT,
    position: POSITION,
    costCenter: null,
    employmentType: EMP_TYPE,
    validFrom: '2024-03-04',
  },
  govIds: { sss: { last4: '1234' }, philhealth: null, pagibig: null, tin: null },
  bankAccount: { last4: '9876' },
  archivedAt: null,
  version: 3,
  birthDate: '1995-06-15',
  address: '12 Sample Street',
  currentSalary: {
    salaryType: 'MONTHLY',
    baseRate: '45000.00',
    isMinimumWageEarner: false,
    validFrom: '2024-03-04',
  },
};

export const DOCUMENT: DocumentDto = {
  id: '0190a0b0-0000-7000-8000-0000000000c1',
  employeeId: ROW.id,
  category: 'CONTRACT',
  title: 'Employment contract',
  employeeVisible: true,
  version: 1,
  scanStatus: 'CLEAN',
  createdAt: '2026-12-01T02:00:00.000Z',
  file: { originalName: 'contract.pdf', mime: 'application/pdf', sizeBytes: 20480 },
};
