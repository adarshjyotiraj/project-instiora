import type { Request, Response } from 'express';
import type { FilterQuery } from 'mongoose';
import { AppError } from '../errors.js';
import type { User } from '../models/auth.js';
import {
  type AuthDependencies,
  invalidCredentials,
  invalidResetToken,
  lockIdentityPolicy,
  unauthenticated,
  writeAudit,
} from './context.js';
import {
  createOpaqueToken,
  digestToken,
  hashPassword,
  resetLifetimeMs,
  verifyPassword,
} from './crypto.js';
import { activeSession, readAuthenticatedUser, revokeUserSessions, startSession } from './session.js';

const failedAttemptsLimit = 5;
const loginLockMs = 15 * 60 * 1000;
const staffRoles: User['role'][] = ['admin', 'staff', 'teacher'];

const unlockedAt = (now: Date) => ({ $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }] });

async function recordFailedLogin(deps: AuthDependencies, res: Response, user?: User | null, countFailure = false) {
  if (!countFailure || !user) {
    await writeAudit(deps, res, 'login_failed', user?._id);
    return;
  }
  const { models, instituteId } = deps;
  await models.connection.transaction(async (session) => {
    const now = new Date();
    await models.User.updateOne(
      {
        _id: user._id,
        instituteId,
        active: true,
        credentialVersion: user.credentialVersion,
        ...unlockedAt(now),
      },
      [
        { $set: {
          failedLoginCount: {
            $cond: [
              { $eq: [{ $ifNull: ['$lockedUntil', null] }, null] },
              { $add: [{ $ifNull: ['$failedLoginCount', 0] }, 1] },
              1,
            ],
          },
        } },
        { $set: {
          lockedUntil: {
            $cond: [
              { $gte: ['$failedLoginCount', failedAttemptsLimit] },
              new Date(now.getTime() + loginLockMs),
              null,
            ],
          },
        } },
      ],
      { session },
    );
    await writeAudit(deps, res, 'login_failed', user._id, session);
  });
}

export async function loginWithPassword(
  deps: AuthDependencies,
  res: Response,
  { identifier, password, portal }: { identifier: string; password: string; portal?: 'student' | 'staff' | undefined },
  dummyHash: string,
) {
  const { models, instituteId } = deps;
  const normalizedIdentifier = identifier.trim().toLowerCase();
  const identity = normalizedIdentifier.includes('@') ? { email: normalizedIdentifier } : { username: normalizedIdentifier };
  const user = await models.User.findOne({ instituteId, ...identity, active: true }).select('+passwordHash').lean();
  const valid = await verifyPassword(user?.passwordHash ?? dummyHash, password);
  const allowedRoles = portal === 'student' ? ['student'] : portal === 'staff' ? staffRoles : undefined;
  const correctPortal = user && (!allowedRoles || allowedRoles.includes(user.role));
  const locked = user?.lockedUntil && user.lockedUntil.getTime() > Date.now();
  if (!user?.passwordHash || !valid || locked || !correctPortal) {
    // A failed attempt in the wrong portal should not penalize the account.
    await recordFailedLogin(deps, res, user, !valid && !locked && !!correctPortal);
    throw invalidCredentials();
  }
  const result = await models.connection.transaction(async (session) => {
    const { settings } = await lockIdentityPolicy(deps, session);
    if (!settings.passwordLoginEnabled) {
      await writeAudit(deps, res, 'login_failed', user._id, session);
      return;
    }
    const filter: FilterQuery<User> = {
      _id: user._id,
      instituteId,
      active: true,
      credentialVersion: user.credentialVersion,
      ...unlockedAt(new Date()),
    };
    if (allowedRoles) {
      filter.role = { $in: allowedRoles };
    }
    const authenticated = await models.User.findOneAndUpdate(
      filter,
      { $set: { failedLoginCount: 0, lockedUntil: null } },
      { session, returnDocument: 'after' },
    ).lean();
    if (!authenticated) {
      await writeAudit(deps, res, 'login_failed', user._id, session);
      return;
    }
    const cookies = await startSession(deps, authenticated, session);
    await writeAudit(deps, res, 'login', authenticated._id, session);
    return { user: authenticated, cookies };
  });
  if (!result) {
    throw invalidCredentials();
  }
  return result;
}

const replacePassword = (passwordHash: string) => ({
  $set: { passwordHash, mustChangePassword: false, failedLoginCount: 0, lockedUntil: null },
  $inc: { credentialVersion: 1 },
  $unset: { resetTokenHash: '', resetExpiresAt: '' },
});

export async function changePassword(
  deps: AuthDependencies,
  req: Request,
  res: Response,
  { currentPassword, newPassword }: { currentPassword: string; newPassword: string },
) {
  const { user, claims } = await readAuthenticatedUser(deps, req, true);
  if (!user.passwordHash || !await verifyPassword(user.passwordHash, currentPassword)) {
    await writeAudit(deps, res, 'password_change_failed', user._id);
    throw new AppError(401, 'INVALID_CREDENTIALS', 'The current password is incorrect.');
  }
  if (newPassword === currentPassword) {
    throw new AppError(400, 'PASSWORD_REUSE', 'Choose a different password.');
  }
  const { models, instituteId } = deps;
  const passwordHash = await hashPassword(newPassword);
  const result = await models.connection.transaction(async (session) => {
    if (!(await lockIdentityPolicy(deps, session)).settings.passwordLoginEnabled) throw unauthenticated();
    if (!await activeSession(deps, claims, session)) {
      return;
    }
    const changed = await models.User.findOneAndUpdate(
      { _id: user._id, instituteId, active: true, credentialVersion: user.credentialVersion },
      replacePassword(passwordHash),
      { session, returnDocument: 'after' },
    ).lean();
    if (!changed) {
      return;
    }
    await revokeUserSessions(deps, changed, session);
    const cookies = await startSession(deps, changed, session);
    await writeAudit(deps, res, 'password_changed', changed._id, session);
    return { user: changed, cookies };
  });
  if (!result) {
    throw unauthenticated();
  }
  return result;
}

export async function requestPasswordReset(deps: AuthDependencies, email: string) {
  const { models, instituteId } = deps;
  const token = createOpaqueToken();
  const expiresAt = new Date(Date.now() + resetLifetimeMs);
  const user = await models.User.findOneAndUpdate(
    { instituteId, email: email.trim().toLowerCase(), active: true, passwordHash: { $type: 'string' } },
    { $set: { resetTokenHash: digestToken(token), resetExpiresAt: expiresAt } },
  ).select('email role').lean();
  if (user?.email) {
    try {
      await deps.sendPasswordReset({ email: user.email, role: user.role, token, expiresAt });
    } catch {
      deps.onPasswordResetSendError?.();
    }
  }
}

export async function resetPassword(deps: AuthDependencies, res: Response, token: string, newPassword: string) {
  const { models, instituteId } = deps;
  const baseFilter = { instituteId, active: true, resetTokenHash: digestToken(token), passwordHash: { $type: 'string' } };
  if (!await models.User.exists({ ...baseFilter, resetExpiresAt: { $gt: new Date() } })) {
    throw invalidResetToken();
  }
  const passwordHash = await hashPassword(newPassword);
  const updated = await models.connection.transaction(async (session) => {
    if (!(await lockIdentityPolicy(deps, session)).settings.passwordLoginEnabled) throw invalidResetToken();
    const user = await models.User.findOneAndUpdate(
      { ...baseFilter, resetExpiresAt: { $gt: new Date() } },
      replacePassword(passwordHash),
      { session, returnDocument: 'after' },
    ).lean();
    if (!user) {
      return false;
    }
    await revokeUserSessions(deps, user, session);
    await writeAudit(deps, res, 'password_reset', user._id, session);
    return true;
  });
  if (!updated) {
    throw invalidResetToken();
  }
}
