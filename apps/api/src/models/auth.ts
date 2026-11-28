import {
  identityPolicySchema,
  type IdentityPolicy,
  normalizedEmailSchema,
  roles,
  usernameSchema,
} from '@instiora/shared';
import { Schema, type Connection, type Model, type Types } from 'mongoose';

export interface Institute {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
  name: string;
  settings: IdentityPolicy;
  bootstrapAdminId?: Types.ObjectId;
}

export interface User {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
  displayName: string;
  username: string;
  email?: string;
  role: (typeof roles)[number];
  active: boolean;
  passwordHash: string;
  mustChangePassword: boolean;
  credentialVersion: number;
  failedLoginCount: number;
  lockedUntil: Date | null;
  resetTokenHash?: string;
  resetExpiresAt?: Date;
}

export interface RefreshSession {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
  userId: Types.ObjectId;
  credentialVersion: number;
  expiresAt: Date;
  revokedAt: Date | null;
  lastRefreshedAt: Date;
}

interface RefreshToken {
  instituteId: Types.ObjectId;
  sessionId: Types.ObjectId;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
}

export type AuditEvent =
  | 'attendance_updated'
  | 'login'
  | 'login_failed'
  | 'logout'
  | 'mark_updated'
  | 'password_change_failed'
  | 'password_changed'
  | 'password_reset'
  | 'refresh_reuse';

interface AuditLog {
  instituteId: Types.ObjectId;
  event: AuditEvent;
  userId?: Types.ObjectId;
  entityId?: Types.ObjectId;
  studentId?: Types.ObjectId;
  occurredAt: Date;
  requestId?: string;
}

const embedded = { _id: false, strict: 'throw' } as const;

const googleSettings = new Schema<IdentityPolicy['google']>({
  enabled: { type: Boolean, required: true, default: false },
}, embedded);

const microsoftSettings = new Schema<IdentityPolicy['microsoft']>({
  enabled: { type: Boolean, required: true, default: false },
  allowedTenantIds: { type: [String], default: () => [] },
}, embedded);

const instituteSettings = new Schema<IdentityPolicy>({
  passwordLoginEnabled: { type: Boolean, required: true, default: true },
  google: { type: googleSettings, required: true, default: () => ({}) },
  microsoft: { type: microsoftSettings, required: true, default: () => ({}) },
  allowedEmailDomains: { type: [String], default: () => [] },
  personalEmailRoles: { type: [{ type: String, enum: [...roles] }], default: () => ['student'] },
  inviteTtlDays: { type: Number, required: true, default: 7, min: 1, max: 30 },
}, embedded);

const instituteSchema = new Schema<Institute>({
  instituteId: {
    type: Schema.Types.ObjectId,
    required: true,
    immutable: true,
    validate(this: Institute, value: Types.ObjectId) {
      return value.equals(this._id);
    },
  },
  name: { type: String, required: true, trim: true, maxlength: 160 },
  settings: {
    type: instituteSettings,
    required: true,
    default: () => ({}),
    validate: (value: { toObject(): unknown }) => identityPolicySchema.safeParse(value.toObject()).success,
  },
  bootstrapAdminId: { type: Schema.Types.ObjectId, select: false },
}, { collection: 'institutes', timestamps: true, strict: 'throw', autoIndex: true });
instituteSchema.index({ instituteId: 1 }, { unique: true });

const userSchema = new Schema<User>({
  instituteId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  displayName: { type: String, required: true, trim: true, maxlength: 160 },
  username: {
    type: String,
    required: true,
    lowercase: true,
    trim: true,
    validate: (value: string) => usernameSchema.safeParse(value).success,
  },
  email: {
    type: String,
    lowercase: true,
    trim: true,
    validate: (value: string) => normalizedEmailSchema.safeParse(value).success,
  },
  role: { type: String, required: true, enum: [...roles] },
  active: { type: Boolean, required: true, default: true },
  passwordHash: { type: String, required: true, select: false },
  mustChangePassword: { type: Boolean, required: true, default: true },
  credentialVersion: { type: Number, required: true, default: 0, min: 0 },
  failedLoginCount: { type: Number, required: true, default: 0, min: 0 },
  lockedUntil: { type: Date, default: null },
  resetTokenHash: { type: String, select: false },
  resetExpiresAt: { type: Date, select: false },
}, { collection: 'users', timestamps: true, strict: 'throw', autoIndex: true });
userSchema.index({ instituteId: 1, username: 1 }, { unique: true });
userSchema.index({ instituteId: 1, role: 1, displayName: 1, _id: 1 });
userSchema.index({ instituteId: 1, email: 1 }, {
  unique: true,
  partialFilterExpression: { email: { $type: 'string' } },
});
userSchema.index({ instituteId: 1, resetTokenHash: 1 }, {
  unique: true,
  partialFilterExpression: { resetTokenHash: { $type: 'string' } },
});

const sessionSchema = new Schema<RefreshSession>({
  instituteId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  userId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  credentialVersion: { type: Number, required: true, immutable: true, min: 0 },
  expiresAt: { type: Date, required: true, immutable: true },
  revokedAt: { type: Date, default: null },
  lastRefreshedAt: { type: Date, required: true, default: Date.now },
}, { collection: 'refresh_sessions', timestamps: true, strict: 'throw', autoIndex: true });
sessionSchema.index({ instituteId: 1, userId: 1, revokedAt: 1 });
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const tokenSchema = new Schema<RefreshToken>({
  instituteId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  sessionId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  tokenHash: { type: String, required: true, immutable: true, select: false },
  expiresAt: { type: Date, required: true, immutable: true },
  usedAt: { type: Date, default: null },
}, { collection: 'refresh_tokens', strict: 'throw', autoIndex: true });
tokenSchema.index({ instituteId: 1, tokenHash: 1 }, { unique: true });
tokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const auditSchema = new Schema<AuditLog>({
  instituteId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  event: {
    type: String,
    required: true,
    immutable: true,
    enum: [
      'attendance_updated', 'login', 'login_failed', 'logout', 'mark_updated', 'password_change_failed',
      'password_changed', 'password_reset', 'refresh_reuse',
    ],
  },
  occurredAt: { type: Date, required: true, immutable: true, default: Date.now },
  userId: { type: Schema.Types.ObjectId, immutable: true },
  entityId: { type: Schema.Types.ObjectId, immutable: true },
  studentId: { type: Schema.Types.ObjectId, immutable: true },
  requestId: { type: String, immutable: true },
}, { collection: 'audit_logs', strict: 'throw', autoIndex: true });
auditSchema.index({ instituteId: 1, occurredAt: -1 });
auditSchema.index({ instituteId: 1, userId: 1, occurredAt: -1 });

export function createAuthModels(connection: Connection) {
  function model<T>(name: string, schema: Schema<T>) {
    return (connection.models[name] as Model<T> | undefined) ?? connection.model<T>(name, schema);
  }
  const models = {
    Institute: model('Institute', instituteSchema),
    User: model('User', userSchema),
    RefreshSession: model('RefreshSession', sessionSchema),
    RefreshToken: model('RefreshToken', tokenSchema),
    AuditLog: model('AuditLog', auditSchema),
  };

  return {
    ...models,
    connection,
    async initialize() {
      await Promise.all([
        models.Institute.init(),
        models.User.init(),
        models.RefreshSession.init(),
        models.RefreshToken.init(),
        models.AuditLog.init(),
      ]);
    },
  };
}

export type AuthModels = ReturnType<typeof createAuthModels>;
