import {
  identityPolicySchema, oidcProviderNames, reauthenticatePasswordSchema, signInMethodNameSchema,
  type IdentityPolicy, type OidcProviderName, type SignInMethodName,
} from '@instiora/shared';
import { Router, type Request, type Response } from 'express';
import type { ClientSession, Types } from 'mongoose';
import { parse, recordId, requireRecord, requireRole } from '../academics/access.js';
import { getInstitute, lockIdentityPolicy, unauthenticated, writeAudit, type SessionDependencies } from '../auth/context.js';
import { createOpaqueToken, hashPassword, verifyPassword, type AccessClaims } from '../auth/crypto.js';
import { createRequireAuth, requireExpectedActor } from '../auth/router.js';
import { activeSession, activeSessionQuery, readAuthenticatedUser } from '../auth/session.js';
import { AppError } from '../errors.js';
import type { User } from '../models/auth.js';

type Proof = Pick<AccessClaims, 'sessionId' | 'userId' | 'version'>;
type ProviderAvailability = ReadonlySet<OidcProviderName>;
const proofLifetimeMs = 5 * 60_000;

export function providerEnabled(policy: IdentityPolicy, available: ProviderAvailability, provider: OidcProviderName) {
  return available.has(provider) && policy[provider].enabled;
}

function methodEnabled(policy: IdentityPolicy, available: ProviderAvailability, method: SignInMethodName) {
  return method === 'password' ? policy.passwordLoginEnabled : providerEnabled(policy, available, method);
}

function enumerateMethods(user: User, policy: IdentityPolicy, available: ProviderAvailability) {
  return [
    ...(user.passwordHash ? [{ provider: 'password' as const, enabled: policy.passwordLoginEnabled }] : []),
    ...(user.authProviders ?? []).map(({ provider, email, linkedAt }) => ({
      provider, email, linkedAt, enabled: methodEnabled(policy, available, provider),
    })),
  ];
}

export { lockIdentityPolicy };

async function hasRecentReauthentication(deps: SessionDependencies, proof: Proof, session?: ClientSession) {
  const { model, filter } = activeSessionQuery(deps, proof);
  const query = model.exists({ ...filter, reauthenticatedAt: { $gt: new Date(Date.now() - proofLifetimeMs) } });
  return Boolean(await (session ? query.session(session) : query));
}

export async function requireRecentReauthentication(deps: SessionDependencies, proof: Proof, session?: ClientSession) {
  if (!await hasRecentReauthentication(deps, proof, session)) {
    throw new AppError(403, 'REAUTHENTICATION_REQUIRED', 'Verify your sign-in again to manage sign-in methods.');
  }
}

export async function setRecentReauthentication(
  deps: SessionDependencies, proof: Proof, method: SignInMethodName, session: ClientSession,
) {
  const { model, filter } = activeSessionQuery(deps, proof);
  const updated = await model.updateOne(filter, {
    $set: { reauthenticatedAt: new Date(), reauthenticatedWith: method },
  }, { session });
  if (!updated.matchedCount) throw unauthenticated();
}

function findUser(deps: SessionDependencies, id: string | Types.ObjectId, session?: ClientSession) {
  const query = deps.models.User.findOne({ _id: id, instituteId: deps.instituteId }).select('+passwordHash').lean();
  return session ? query.session(session) : query;
}

export async function createIdentityMethodsRouter(deps: SessionDependencies & { configuredProviders: ProviderAvailability }) {
  const router = Router();
  const { models, instituteId, configuredProviders } = deps;
  const dummyHash = await hashPassword(createOpaqueToken());

  router.get('/options', async (_req, res) => {
    const { name, settings } = await getInstitute(deps);
    res.json({
      instituteName: name,
      passwordLoginEnabled: settings.passwordLoginEnabled,
      googleEnabled: providerEnabled(settings, configuredProviders, 'google'),
      microsoftEnabled: providerEnabled(settings, configuredProviders, 'microsoft'),
    });
  });

  router.use(createRequireAuth(deps), requireExpectedActor);

  router.get('/policy', async (_req, res) => {
    requireRole(res, 'admin');
    res.json((await getInstitute(deps)).settings);
  });

  router.put('/policy', async (req, res) => {
    const actor = requireRole(res, 'admin');
    const policy = parse(identityPolicySchema, req.body);
    if (oidcProviderNames.some((name) => policy[name].enabled && !configuredProviders.has(name))) {
      throw new AppError(409, 'PROVIDER_NOT_CONFIGURED', 'Configure the provider on the server before enabling it.');
    }
    const { claims } = await readAuthenticatedUser(deps, req);
    await models.connection.transaction(async (session) => {
      const current = await lockIdentityPolicy(deps, session);
      const user = await findUser(deps, actor.id, session);
      if (!user?.active || user.role !== 'admin' || !await activeSession(deps, claims, session)) throw unauthenticated();
      if (!enumerateMethods(user, policy, configuredProviders).some((method) => method.enabled)) {
        throw new AppError(409, 'LAST_SIGN_IN_METHOD', 'Keep at least one of your sign-in methods enabled.');
      }
      await models.Institute.updateOne(
        { _id: instituteId, instituteId }, { $set: { settings: policy } }, { session, runValidators: true },
      );
      for (const method of signInMethodNameSchema.options) {
        if (!methodEnabled(current.settings, configuredProviders, method) || methodEnabled(policy, configuredProviders, method)) {
          continue;
        }
        await revokeMethodSessions(method, session);
      }
      await writeAudit(deps, res, 'identity_policy_changed', user._id, session);
    });
    res.json(policy);
  });

  router.post('/reauth/password', async (req, res) => {
    const { user, claims } = await readAuthenticatedUser(deps, req, true);
    try {
      const { password } = parse(reauthenticatePasswordSchema, req.body);
      const valid = await verifyPassword(user.passwordHash ?? dummyHash, password);
      if (!user.passwordHash || !valid || (user.lockedUntil && user.lockedUntil.getTime() > Date.now())) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'The password is incorrect.');
      }
      await models.connection.transaction(async (session) => {
        const { settings } = await lockIdentityPolicy(deps, session);
        if (!settings.passwordLoginEnabled) throw new AppError(403, 'PASSWORD_LOGIN_DISABLED', 'Password sign-in is disabled.');
        const current = await findUser(deps, user._id, session);
        if (!current?.active || current.credentialVersion !== claims.version || current.passwordHash !== user.passwordHash) {
          throw unauthenticated();
        }
        await setRecentReauthentication(deps, claims, 'password', session);
        await writeAudit(deps, res, 'identity_reauthenticated', user._id, session);
      });
      res.sendStatus(204);
    } catch (error) {
      if (error instanceof AppError) await writeAudit(deps, res, 'identity_reauth_failed', user._id);
      throw error;
    }
  });

  async function revokeMethodSessions(method: SignInMethodName, session: ClientSession, userId?: Types.ObjectId) {
    const scope = { instituteId, revokedAt: null, ...(userId ? { userId } : {}) };
    const methodFilter = method === 'password'
      ? { $or: [{ method }, { method: { $exists: false } }] }
      : { method };
    await models.RefreshSession.updateMany(
      { ...scope, ...methodFilter }, { $set: { revokedAt: new Date() } }, { session },
    );
    await models.RefreshSession.updateMany(
      { ...scope, reauthenticatedWith: method }, { $unset: { reauthenticatedAt: 1, reauthenticatedWith: 1 } }, { session },
    );
  }

  async function listMethods(req: Request, res: Response, forAdmin = false) {
    const { user, claims } = await readAuthenticatedUser(deps, req, true);
    if (forAdmin) requireRole(res, 'admin');
    const target = forAdmin ? requireRecord(await findUser(deps, recordId(req.params.id)), 'User') : user;
    const [{ settings }, reauthenticated] = await Promise.all([
      getInstitute(deps), hasRecentReauthentication(deps, claims),
    ]);
    res.json({ methods: enumerateMethods(target, settings, configuredProviders), reauthenticated });
  }

  async function removeMethod(req: Request, res: Response, forAdmin = false) {
    const { user, claims } = await readAuthenticatedUser(deps, req);
    try {
      if (forAdmin) requireRole(res, 'admin');
      const id = forAdmin ? recordId(req.params.id) : user._id;
      const method = parse(signInMethodNameSchema, req.params.provider);
      await models.connection.transaction(async (session) => {
        const { settings } = await lockIdentityPolicy(deps, session);
        await requireRecentReauthentication(deps, claims, session);
        const actor = await findUser(deps, user._id, session);
        if (!actor?.active || actor.credentialVersion !== claims.version || (forAdmin && actor.role !== 'admin')) {
          throw unauthenticated();
        }
        const target = requireRecord(await findUser(deps, id, session), 'User');
        const methods = enumerateMethods(target, settings, configuredProviders);
        if (!methods.some(({ provider }) => provider === method)) {
          throw new AppError(404, 'NOT_FOUND', 'That sign-in method is not linked.');
        }
        if (!methods.some(({ provider, enabled }) => provider !== method && enabled)) {
          throw new AppError(409, 'LAST_SIGN_IN_METHOD', 'Keep at least one enabled sign-in method.');
        }
        const update = method === 'password'
          ? { $unset: { passwordHash: 1, resetTokenHash: 1, resetExpiresAt: 1 }, $set: { mustChangePassword: false } }
          : { $pull: { authProviders: { provider: method } } };
        await models.User.updateOne({ _id: id, instituteId }, update, { session });
        await revokeMethodSessions(method, session, id);
        await writeAudit(deps, res, 'identity_unlinked', user._id, session, { entityId: id });
      });
      res.sendStatus(204);
    } catch (error) {
      if (error instanceof AppError) await writeAudit(deps, res, 'identity_unlink_failed', user._id);
      throw error;
    }
  }

  router.get('/methods', (req, res) => listMethods(req, res));
  router.delete('/methods/:provider', (req, res) => removeMethod(req, res));
  router.get('/admin/users/:id/methods', (req, res) => listMethods(req, res, true));
  router.delete('/admin/users/:id/methods/:provider', (req, res) => removeMethod(req, res, true));
  return router;
}
