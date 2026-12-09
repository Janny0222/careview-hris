import {
  DataTypes,
  literal,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
} from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';

export const SCAN_STATUSES = ['PENDING', 'CLEAN', 'INFECTED', 'ERROR', 'NOT_REQUIRED'] as const;
export type ScanStatus = (typeof SCAN_STATUSES)[number];

export class File extends Model<InferAttributes<File>, InferCreationAttributes<File>> {
  declare id: CreationOptional<string>;
  declare storageKey: string;
  declare originalName: string;
  declare mime: string;
  /** bigint: Sequelize returns it as a string. */
  declare sizeBytes: number | string;
  declare sha256: string;
  declare scanStatus: ScanStatus;
  declare scanSignature: CreationOptional<string | null>;
  declare scannedAt: CreationOptional<Date | null>;
  declare retentionUntil: CreationOptional<string | null>;
  declare uploadedBy: CreationOptional<string | null>;
  declare archivedAt: CreationOptional<Date | null>;
  declare version: CreationOptional<number>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

File.init(
  {
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('uuidv7()') },
    storageKey: { type: DataTypes.TEXT, allowNull: false },
    originalName: { type: DataTypes.TEXT, allowNull: false },
    mime: { type: DataTypes.TEXT, allowNull: false },
    sizeBytes: { type: DataTypes.BIGINT, allowNull: false },
    sha256: { type: DataTypes.CHAR(64), allowNull: false },
    scanStatus: { type: DataTypes.TEXT, allowNull: false },
    scanSignature: { type: DataTypes.TEXT, allowNull: true },
    scannedAt: { type: DataTypes.DATE, allowNull: true },
    retentionUntil: { type: DataTypes.DATEONLY, allowNull: true },
    uploadedBy: { type: DataTypes.UUID, allowNull: true },
    archivedAt: { type: DataTypes.DATE, allowNull: true },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    createdBy: { type: DataTypes.UUID, allowNull: true },
    updatedBy: { type: DataTypes.UUID, allowNull: true },
  },
  { sequelize, tableName: 'files', underscored: true },
);

export type FileRow = File;
