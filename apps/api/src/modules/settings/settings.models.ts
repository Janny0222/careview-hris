import {
  DataTypes,
  literal,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
} from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';

export class Company extends Model<InferAttributes<Company>, InferCreationAttributes<Company>> {
  declare id: CreationOptional<string>;
  declare legalName: string;
  declare tradeName: CreationOptional<string | null>;
  declare address: CreationOptional<string | null>;
  declare tinEnc: CreationOptional<Buffer | null>;
  declare sssEmployerNo: CreationOptional<string | null>;
  declare philhealthEmployerNo: CreationOptional<string | null>;
  declare pagibigEmployerNo: CreationOptional<string | null>;
  declare rdoCode: CreationOptional<string | null>;
  declare logoFileId: CreationOptional<string | null>;
  declare version: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

Company.init(
  {
    // Without a defaultValue Sequelize sends id = NULL; this lets PostgreSQL generate it.
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('uuidv7()') },
    legalName: { type: DataTypes.TEXT, allowNull: false },
    tradeName: { type: DataTypes.TEXT, allowNull: true },
    address: { type: DataTypes.TEXT, allowNull: true },
    tinEnc: { type: DataTypes.BLOB, allowNull: true },
    sssEmployerNo: { type: DataTypes.TEXT, allowNull: true },
    philhealthEmployerNo: { type: DataTypes.TEXT, allowNull: true },
    pagibigEmployerNo: { type: DataTypes.TEXT, allowNull: true },
    rdoCode: { type: DataTypes.TEXT, allowNull: true },
    logoFileId: { type: DataTypes.UUID, allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    createdBy: { type: DataTypes.UUID, allowNull: true },
    updatedBy: { type: DataTypes.UUID, allowNull: true },
  },
  { sequelize, tableName: 'companies', underscored: true },
);

export class SystemSetting extends Model<
  InferAttributes<SystemSetting>,
  InferCreationAttributes<SystemSetting>
> {
  declare key: string;
  declare value: unknown;
  declare version: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

SystemSetting.init(
  {
    key: { type: DataTypes.TEXT, primaryKey: true },
    value: { type: DataTypes.JSONB, allowNull: false },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    createdBy: { type: DataTypes.UUID, allowNull: true },
    updatedBy: { type: DataTypes.UUID, allowNull: true },
  },
  { sequelize, tableName: 'system_settings', underscored: true },
);

export class JobProgress extends Model<
  InferAttributes<JobProgress>,
  InferCreationAttributes<JobProgress>
> {
  declare jobId: string;
  declare queue: string;
  declare status: CreationOptional<'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED'>;
  declare progress: CreationOptional<number>;
  declare message: CreationOptional<string | null>;
  declare result: CreationOptional<unknown>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

JobProgress.init(
  {
    jobId: { type: DataTypes.TEXT, primaryKey: true },
    queue: { type: DataTypes.TEXT, allowNull: false },
    status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'QUEUED' },
    progress: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    message: { type: DataTypes.TEXT, allowNull: true },
    result: { type: DataTypes.JSONB, allowNull: true },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    createdBy: { type: DataTypes.UUID, allowNull: true },
    updatedBy: { type: DataTypes.UUID, allowNull: true },
  },
  { sequelize, tableName: 'jobs_progress', underscored: true },
);
