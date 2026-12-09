import type { EmployeeStatus, SalaryType } from '@careview/shared';
import {
  DataTypes,
  literal,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
} from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';

const uuidPk = { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('uuidv7()') };

/** Audit columns shared by every table (matches the migration's AUDIT_COLS). */
const auditAttrs = {
  archivedAt: { type: DataTypes.DATE, allowNull: true },
  version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  createdAt: DataTypes.DATE,
  updatedAt: DataTypes.DATE,
  createdBy: { type: DataTypes.UUID, allowNull: true },
  updatedBy: { type: DataTypes.UUID, allowNull: true },
};

const opts = (tableName: string) => ({ sequelize, tableName, underscored: true });

export class Employee extends Model<InferAttributes<Employee>, InferCreationAttributes<Employee>> {
  declare id: CreationOptional<string>;
  declare employeeNo: string;
  declare lastName: string;
  declare firstName: string;
  declare middleName: CreationOptional<string | null>;
  declare suffix: CreationOptional<string | null>;
  declare birthDate: CreationOptional<string | null>;
  declare personalEmail: CreationOptional<string | null>;
  declare companyEmail: CreationOptional<string | null>;
  declare mobile: CreationOptional<string | null>;
  declare address: CreationOptional<string | null>;
  declare emergencyContactName: CreationOptional<string | null>;
  declare emergencyContactRelationship: CreationOptional<string | null>;
  declare emergencyContactPhone: CreationOptional<string | null>;
  declare companyId: string;
  declare dateHired: string;
  declare regularizationDate: CreationOptional<string | null>;
  declare separationDate: CreationOptional<string | null>;
  declare separationReason: CreationOptional<string | null>;
  declare archivedAt: CreationOptional<Date | null>;
  declare version: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

Employee.init(
  {
    id: uuidPk,
    employeeNo: { type: DataTypes.TEXT, allowNull: false, unique: true },
    lastName: { type: DataTypes.TEXT, allowNull: false },
    firstName: { type: DataTypes.TEXT, allowNull: false },
    middleName: { type: DataTypes.TEXT, allowNull: true },
    suffix: { type: DataTypes.TEXT, allowNull: true },
    birthDate: { type: DataTypes.DATEONLY, allowNull: true },
    personalEmail: { type: DataTypes.CITEXT, allowNull: true },
    companyEmail: { type: DataTypes.CITEXT, allowNull: true, unique: true },
    mobile: { type: DataTypes.TEXT, allowNull: true },
    address: { type: DataTypes.TEXT, allowNull: true },
    emergencyContactName: { type: DataTypes.TEXT, allowNull: true },
    emergencyContactRelationship: { type: DataTypes.TEXT, allowNull: true },
    emergencyContactPhone: { type: DataTypes.TEXT, allowNull: true },
    companyId: { type: DataTypes.UUID, allowNull: false },
    dateHired: { type: DataTypes.DATEONLY, allowNull: false },
    regularizationDate: { type: DataTypes.DATEONLY, allowNull: true },
    separationDate: { type: DataTypes.DATEONLY, allowNull: true },
    separationReason: { type: DataTypes.TEXT, allowNull: true },
    ...auditAttrs,
  },
  opts('employees'),
);

/**
 * One row per employee. `*Enc` holds the encrypted ID, `*Last4` the display suffix and `*Hash`
 * the blind index used for uniqueness (the audit redactor masks `*Enc` and `*Hash`, not `*Last4`).
 */
export class EmployeeGovIds extends Model<
  InferAttributes<EmployeeGovIds>,
  InferCreationAttributes<EmployeeGovIds>
> {
  declare employeeId: string;
  declare sssEnc: CreationOptional<Buffer | null>;
  declare sssLast4: CreationOptional<string | null>;
  declare sssHash: CreationOptional<string | null>;
  declare philhealthEnc: CreationOptional<Buffer | null>;
  declare philhealthLast4: CreationOptional<string | null>;
  declare philhealthHash: CreationOptional<string | null>;
  declare pagibigEnc: CreationOptional<Buffer | null>;
  declare pagibigLast4: CreationOptional<string | null>;
  declare pagibigHash: CreationOptional<string | null>;
  declare tinEnc: CreationOptional<Buffer | null>;
  declare tinLast4: CreationOptional<string | null>;
  declare tinHash: CreationOptional<string | null>;
  declare archivedAt: CreationOptional<Date | null>;
  declare version: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

const blob = { type: DataTypes.BLOB, allowNull: true };
const text = { type: DataTypes.TEXT, allowNull: true };
const govAttrs = {
  sssEnc: blob,
  sssLast4: text,
  sssHash: text,
  philhealthEnc: blob,
  philhealthLast4: text,
  philhealthHash: text,
  pagibigEnc: blob,
  pagibigLast4: text,
  pagibigHash: text,
  tinEnc: blob,
  tinLast4: text,
  tinHash: text,
};

EmployeeGovIds.init(
  { employeeId: { type: DataTypes.UUID, primaryKey: true }, ...govAttrs, ...auditAttrs },
  opts('employee_gov_ids'),
);

export class EmployeeBankAccount extends Model<
  InferAttributes<EmployeeBankAccount>,
  InferCreationAttributes<EmployeeBankAccount>
> {
  declare id: CreationOptional<string>;
  declare employeeId: string;
  declare bankName: string;
  declare accountName: string;
  declare accountNoEnc: Buffer;
  declare accountNoLast4: string;
  declare isPrimary: CreationOptional<boolean>;
  declare validFrom: string;
  declare validTo: CreationOptional<string | null>;
  declare archivedAt: CreationOptional<Date | null>;
  declare version: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

EmployeeBankAccount.init(
  {
    id: uuidPk,
    employeeId: { type: DataTypes.UUID, allowNull: false },
    bankName: { type: DataTypes.TEXT, allowNull: false },
    accountName: { type: DataTypes.TEXT, allowNull: false },
    accountNoEnc: { type: DataTypes.BLOB, allowNull: false },
    accountNoLast4: { type: DataTypes.TEXT, allowNull: false },
    isPrimary: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    validFrom: { type: DataTypes.DATEONLY, allowNull: false },
    validTo: { type: DataTypes.DATEONLY, allowNull: true },
    ...auditAttrs,
  },
  opts('employee_bank_accounts'),
);

export class EmploymentHistory extends Model<
  InferAttributes<EmploymentHistory>,
  InferCreationAttributes<EmploymentHistory>
> {
  declare id: CreationOptional<string>;
  declare employeeId: string;
  declare validFrom: string;
  declare validTo: CreationOptional<string | null>;
  declare branchId: string;
  declare departmentId: string;
  declare positionId: string;
  declare costCenterId: CreationOptional<string | null>;
  declare employmentTypeId: string;
  declare changeReason: CreationOptional<string | null>;
  declare archivedAt: CreationOptional<Date | null>;
  declare version: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

EmploymentHistory.init(
  {
    id: uuidPk,
    employeeId: { type: DataTypes.UUID, allowNull: false },
    validFrom: { type: DataTypes.DATEONLY, allowNull: false },
    validTo: { type: DataTypes.DATEONLY, allowNull: true },
    branchId: { type: DataTypes.UUID, allowNull: false },
    departmentId: { type: DataTypes.UUID, allowNull: false },
    positionId: { type: DataTypes.UUID, allowNull: false },
    costCenterId: { type: DataTypes.UUID, allowNull: true },
    employmentTypeId: { type: DataTypes.UUID, allowNull: false },
    changeReason: { type: DataTypes.TEXT, allowNull: true },
    ...auditAttrs,
  },
  opts('employment_history'),
);

export class EmployeeStatusHistory extends Model<
  InferAttributes<EmployeeStatusHistory>,
  InferCreationAttributes<EmployeeStatusHistory>
> {
  declare id: CreationOptional<string>;
  declare employeeId: string;
  declare status: EmployeeStatus;
  declare validFrom: string;
  declare validTo: CreationOptional<string | null>;
  declare reason: CreationOptional<string | null>;
  declare archivedAt: CreationOptional<Date | null>;
  declare version: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

EmployeeStatusHistory.init(
  {
    id: uuidPk,
    employeeId: { type: DataTypes.UUID, allowNull: false },
    status: { type: DataTypes.TEXT, allowNull: false },
    validFrom: { type: DataTypes.DATEONLY, allowNull: false },
    validTo: { type: DataTypes.DATEONLY, allowNull: true },
    reason: { type: DataTypes.TEXT, allowNull: true },
    ...auditAttrs,
  },
  opts('employee_status_history'),
);

export class SalaryHistory extends Model<
  InferAttributes<SalaryHistory>,
  InferCreationAttributes<SalaryHistory>
> {
  declare id: CreationOptional<string>;
  declare employeeId: string;
  declare validFrom: string;
  declare validTo: CreationOptional<string | null>;
  declare salaryType: SalaryType;
  /** numeric(14,2) as a string, never a JS number. */
  declare baseRate: string;
  declare isMinimumWageEarner: CreationOptional<boolean>;
  declare reason: CreationOptional<string | null>;
  declare source: CreationOptional<'MANUAL' | 'IMPORT'>;
  declare importBatchId: CreationOptional<string | null>;
  declare archivedAt: CreationOptional<Date | null>;
  declare version: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

SalaryHistory.init(
  {
    id: uuidPk,
    employeeId: { type: DataTypes.UUID, allowNull: false },
    validFrom: { type: DataTypes.DATEONLY, allowNull: false },
    validTo: { type: DataTypes.DATEONLY, allowNull: true },
    salaryType: { type: DataTypes.TEXT, allowNull: false },
    baseRate: { type: DataTypes.DECIMAL(14, 2), allowNull: false },
    isMinimumWageEarner: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    reason: { type: DataTypes.TEXT, allowNull: true },
    source: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'MANUAL' },
    importBatchId: { type: DataTypes.UUID, allowNull: true },
    ...auditAttrs,
  },
  opts('salary_history'),
);
