import {
  DataTypes,
  literal,
  Model,
  type CreationOptional,
  type InferAttributes,
  type InferCreationAttributes,
} from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';

export class Role extends Model<InferAttributes<Role>, InferCreationAttributes<Role>> {
  declare id: CreationOptional<string>;
  declare code: string;
  declare name: string;
  declare isSystem: CreationOptional<boolean>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

Role.init(
  {
    // Without a defaultValue Sequelize sends id = NULL; this lets PostgreSQL generate it.
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('uuidv7()') },
    code: { type: DataTypes.TEXT, allowNull: false, unique: true },
    name: { type: DataTypes.TEXT, allowNull: false },
    isSystem: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    createdBy: { type: DataTypes.UUID, allowNull: true },
    updatedBy: { type: DataTypes.UUID, allowNull: true },
  },
  { sequelize, tableName: 'roles', underscored: true },
);

export class Permission extends Model<
  InferAttributes<Permission>,
  InferCreationAttributes<Permission>
> {
  declare id: CreationOptional<string>;
  declare key: string;
  declare description: string;
  declare isSensitive: CreationOptional<boolean>;
  declare createdAt: CreationOptional<Date>;
  declare updatedAt: CreationOptional<Date>;
  declare createdBy: CreationOptional<string | null>;
  declare updatedBy: CreationOptional<string | null>;
}

Permission.init(
  {
    // Without a defaultValue Sequelize sends id = NULL; this lets PostgreSQL generate it.
    id: { type: DataTypes.UUID, primaryKey: true, defaultValue: literal('uuidv7()') },
    key: { type: DataTypes.TEXT, allowNull: false, unique: true },
    description: { type: DataTypes.TEXT, allowNull: false },
    isSensitive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    createdAt: DataTypes.DATE,
    updatedAt: DataTypes.DATE,
    createdBy: { type: DataTypes.UUID, allowNull: true },
    updatedBy: { type: DataTypes.UUID, allowNull: true },
  },
  { sequelize, tableName: 'permissions', underscored: true },
);

export class RolePermission extends Model<
  InferAttributes<RolePermission>,
  InferCreationAttributes<RolePermission>
> {
  declare roleId: string;
  declare permissionId: string;
  declare grantedAt: CreationOptional<Date>;
}

RolePermission.init(
  {
    roleId: { type: DataTypes.UUID, primaryKey: true },
    permissionId: { type: DataTypes.UUID, primaryKey: true },
    grantedAt: DataTypes.DATE,
  },
  { sequelize, tableName: 'role_permissions', underscored: true, timestamps: false },
);

export class UserRole extends Model<InferAttributes<UserRole>, InferCreationAttributes<UserRole>> {
  declare userId: string;
  declare roleId: string;
  declare grantedBy: CreationOptional<string | null>;
  declare grantedAt: CreationOptional<Date>;
}

UserRole.init(
  {
    userId: { type: DataTypes.UUID, primaryKey: true },
    roleId: { type: DataTypes.UUID, primaryKey: true },
    grantedBy: { type: DataTypes.UUID, allowNull: true },
    grantedAt: DataTypes.DATE,
  },
  { sequelize, tableName: 'user_roles', underscored: true, timestamps: false },
);
