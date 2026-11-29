import type { AuthUser } from '@instiora/shared';
import type { Response } from 'express';
import type { ClientSession, Types } from 'mongoose';
import { AppError } from '../errors.js';
import type { AuditEvent, AuthModels, User } from '../models/auth.js';

export interface SessionDependencies {
  models: AuthModels;
  instituteId: Types.ObjectId;
  jwtSecret: string;
}

export interface AuthDependencies extends SessionDependencies {
  secureCookies: boolean;
  sendPasswordReset(input: { email: string; token: string; role: User['role']; expiresAt: Date }): Promise<void>;
  onPasswordResetSendError?(): void;
}

export async function getInstitute({ models, instituteId }: SessionDependencies) {
  const institute = await models.Institute.findOne({ _id: instituteId, instituteId }).lean();
  if (!institute) {
    throw new AppError(503, 'INSTITUTE_NOT_CONFIGURED', 'The institute has not been configured.');
  }
  return institute;
}

export async function lockIdentityPolicy(deps: SessionDependencies, session: ClientSession) {
  const { models, instituteId } = deps;
  const institute = await models.Institute.findOneAndUpdate(
    { _id: instituteId, instituteId }, { $inc: { identityRevision: 1 } },
    { session, new: true, timestamps: false },
  ).lean();
  if (!institute) throw new AppError(503, 'INSTITUTE_NOT_CONFIGURED', 'The institute has not been configured.');
  return institute;
}

export async function requirePasswordLogin(deps: SessionDependencies) {
  const institute = await getInstitute(deps);
  if (!institute.settings.passwordLoginEnabled) {
    throw new AppError(403, 'PASSWORD_LOGIN_DISABLED', 'Password sign-in is disabled.');
  }
}

export const invalidCredentials = () => new AppError(401, 'INVALID_CREDENTIALS', 'Invalid sign-in credentials.');
export const unauthenticated = () => new AppError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
export const invalidResetToken = () => new AppError(400, 'INVALID_RESET_TOKEN', 'This reset link is invalid or expired.');

export function publicUser(user: User): AuthUser {
  return {
    id: user._id.toString(),
    displayName: user.displayName,
    role: user.role,
    mustChangePassword: user.mustChangePassword,
  };
}

export async function writeAudit(
  { models, instituteId }: SessionDependencies,
  res: Response,
  event: AuditEvent,
  userId?: Types.ObjectId,
  session?: ClientSession,
  target?: { entityId?: Types.ObjectId; studentId?: Types.ObjectId; previousRole?: User['role']; newRole?: User['role'] },
) {
  const requestId = typeof res.locals.requestId === 'string' ? res.locals.requestId : undefined;
  const entry = { instituteId, event, userId, requestId, ...target };
  if (session) {
    await models.AuditLog.create([entry], { session });
  } else {
    await models.AuditLog.create(entry);
  }
}
