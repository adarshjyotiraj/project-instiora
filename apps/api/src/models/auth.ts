import {
  identityPolicySchema,
  instituteDirectorySchema,
  type IdentityPolicy,
  type InstituteDirectory,
  normalizedEmailSchema,
  oidcProviderNames,
  roles,
  signInMethodNameSchema,
  type OidcProviderName,
  type SignInMethodName,
  usernameSchema,
} from '@instiora/shared';
import { Schema, type Connection, type Model, type Types } from 'mongoose';

export interface Institute {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
  name: string;
  paymentInstructions?: string;
  directory?: InstituteDirectory;
  settings: IdentityPolicy;
  identityRevision: number;
  bootstrapAdminId?: Types.ObjectId;
}

export interface AuthProviderLink {
  provider: OidcProviderName;
  subject: string;
  tenantId?: string;
  email?: string;
  linkedAt: Date;
}

export interface User {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
  displayName: string;
  username: string;
  email?: string;
  role: (typeof roles)[number];
  active: boolean;
  passwordHash?: string;
  authProviders: AuthProviderLink[];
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
  method: SignInMethodName;
  reauthenticatedAt?: Date;
  reauthenticatedWith?: SignInMethodName;
}

interface RefreshToken {
  instituteId: Types.ObjectId;
  sessionId: Types.ObjectId;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
}

const auditEvents = [
  'attendance_updated', 'login', 'login_failed', 'logout', 'mark_updated', 'password_change_failed',
  'password_changed', 'password_reset', 'refresh_reuse', 'identity_linked', 'identity_link_failed',
  'identity_unlinked', 'identity_unlink_failed', 'identity_reauthenticated', 'identity_reauth_failed',
  'identity_policy_changed', 'identity_invite_issued', 'identity_invite_reissued', 'identity_invite_revoked',
  'identity_registration_csv', 'identity_password_reset', 'identity_email_changed', 'identity_role_changed',
  'fee_demand_created', 'fee_demand_updated', 'fee_payment_recorded', 'fee_payment_reversed', 'fee_instructions_updated',
  'fee_structure_created', 'fee_structure_updated',
  'campus_publication_published', 'campus_leave_submitted', 'campus_leave_reviewed', 'campus_syllabus_updated',
  'campus_grievance_submitted', 'campus_grievance_triaged', 'campus_grievance_replied',
  'learning_assignment_created', 'learning_assignment_updated', 'learning_submission_saved', 'learning_submission_graded',
  'learning_material_created', 'learning_material_updated', 'learning_lesson_plan_created', 'learning_lesson_plan_updated',
  'learning_content_created', 'learning_content_updated',
  'campus_module_updated', 'campus_service_updated', 'institute_directory_updated',
  'library_book_created', 'library_book_updated', 'library_reservation_created', 'library_reservation_updated',
  'gallery_album_created', 'gallery_album_updated', 'gallery_photo_added', 'gallery_photo_removed',
] as const;
export type AuditEvent = (typeof auditEvents)[number];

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
  paymentInstructions: { type: String, maxlength: 4000, default: '' },
  directory: {
    type: Schema.Types.Mixed,
    validate: (value: unknown) => instituteDirectorySchema.safeParse(value).success,
  },
  settings: {
    type: instituteSettings,
    required: true,
    default: () => ({}),
    validate: (value: { toObject(): unknown }) => identityPolicySchema.safeParse(value.toObject()).success,
  },
  identityRevision: { type: Number, default: 0, select: false },
  bootstrapAdminId: { type: Schema.Types.ObjectId, select: false },
}, { collection: 'institutes', timestamps: true, strict: 'throw', autoIndex: true });
instituteSchema.index({ instituteId: 1 }, { unique: true });

const authProviderSchema = new Schema<AuthProviderLink>({
  provider: { type: String, enum: [...oidcProviderNames], required: true },
  subject: { type: String, required: true, maxlength: 255 },
  tenantId: { type: String, maxlength: 64 },
  email: { type: String, maxlength: 254 },
  linkedAt: { type: Date, required: true, default: Date.now },
}, embedded);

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
  passwordHash: { type: String, select: false },
  authProviders: { type: [authProviderSchema], default: () => [] },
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
userSchema.index({
  instituteId: 1, 'authProviders.provider': 1, 'authProviders.subject': 1, 'authProviders.tenantId': 1,
}, {
  unique: true,
  partialFilterExpression: { 'authProviders.subject': { $type: 'string' } },
});

const sessionSchema = new Schema<RefreshSession>({
  instituteId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  userId: { type: Schema.Types.ObjectId, required: true, immutable: true },
  credentialVersion: { type: Number, required: true, immutable: true, min: 0 },
  expiresAt: { type: Date, required: true, immutable: true },
  revokedAt: { type: Date, default: null },
  lastRefreshedAt: { type: Date, required: true, default: Date.now },
  method: { type: String, enum: signInMethodNameSchema.options, default: 'password', immutable: true },
  reauthenticatedAt: { type: Date },
  reauthenticatedWith: { type: String, enum: signInMethodNameSchema.options },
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
    enum: [...auditEvents],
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
