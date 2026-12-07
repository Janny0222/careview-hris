import {
  DataTypes,
  literal,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
} from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';

export type SessionScope = 'FULL' | 'MFA_ENROLL';

export class Session extends Model<InferAttributes<Session>, InferCreationAttributes<Session>> {
  declare id: CreationOptional<string>;
  declare userId: string;
  declare refreshTokenHash: string;
  declare previousTokenHash: CreationOptional<string | null>;
  declare rotatedAt: CreationOptional<Date | null>;
  declare familyId: string;
  declare expiresAt: Date;
  declare lastUsedAt: CreationOptional<Date>;
  declare revokedAt: CreationOptional<Date | null>;
  declare revokeReason: CreationOptional<string | null>;
  declare ip: CreationOptional<string | null>;
  declare userAgent: CreationOptional<string | null>;
  declare scope: CreationOptional<SessionScope>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

Session.init(
  {
    // Without a defaultValue Sequelize sends id = NULL; this lets PostgreSQL generate it.
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('uuidv7()') },
    userId: { type: DataTypes.UUID, allowNull: false },
    refreshTokenHash: { type: DataTypes.TEXT, allowNull: false, unique: true },
    previousTokenHash: { type: DataTypes.TEXT, allowNull: true },
    rotatedAt: { type: DataTypes.DATE, allowNull: true },
    familyId: { type: DataTypes.UUID, allowNull: false },
    expiresAt: { type: DataTypes.DATE, allowNull: false },
    lastUsedAt: DataTypes.DATE,
    revokedAt: { type: DataTypes.DATE, allowNull: true },
    revokeReason: { type: DataTypes.TEXT, allowNull: true },
    ip: { type: DataTypes.TEXT, allowNull: true },
    userAgent: { type: DataTypes.TEXT, allowNull: true },
    scope: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'FULL' },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    createdBy: { type: DataTypes.UUID, allowNull: true },
    updatedBy: { type: DataTypes.UUID, allowNull: true },
  },
  { sequelize, tableName: 'sessions', underscored: true },
);

export class RecoveryCode extends Model<
  InferAttributes<RecoveryCode>,
  InferCreationAttributes<RecoveryCode>
> {
  declare id: CreationOptional<string>;
  declare userId: string;
  declare codeHash: string;
  declare usedAt: CreationOptional<Date | null>;
  declare createdAt: CreationOptional<Date>;
}

RecoveryCode.init(
  {
    // Without a defaultValue Sequelize sends id = NULL; this lets PostgreSQL generate it.
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('uuidv7()') },
    userId: { type: DataTypes.UUID, allowNull: false },
    codeHash: { type: DataTypes.TEXT, allowNull: false },
    usedAt: { type: DataTypes.DATE, allowNull: true },
    createdAt: DataTypes.DATE,
  },
  { sequelize, tableName: 'mfa_recovery_codes', underscored: true, updatedAt: false },
);
