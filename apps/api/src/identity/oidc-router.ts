import { oidcProviderNameSchema, type IdentityPolicy, type OidcProviderName } from '@instiora/shared';
import { Router, type Request, type Response } from 'express';
import { Types, type ClientSession, type FilterQuery, type Model } from 'mongoose';
import { z } from 'zod';
import { getInstitute, publicUser, unauthenticated, writeAudit, type SessionDependencies } from '../auth/context.js';
import { createOpaqueToken, digestToken, isOpaqueToken } from '../auth/crypto.js';
import { requireExpectedActor } from '../auth/router.js';
import { activeSessionQuery, readAuthenticatedUser, setSessionCookies, startSession } from '../auth/session.js';
import { AppError } from '../errors.js';
import type { AuthProviderLink, User } from '../models/auth.js';
import { consumeIdentityInvite, type IdentityInviteModel } from './invite.js';
import { lockIdentityPolicy, requireRecentReauthentication, setRecentReauthentication } from './methods.js';
import { readOidcIdentity, type OidcIdentity } from './oidc-policy.js';
import type { OidcProviders } from './oidc-provider.js';
import { oidcOperations, oidcPortals, type OidcOperation, type OidcPortal, type OidcState } from './oidc-state.js';

interface OidcDependencies extends SessionDependencies {
  secureCookies: boolean;
  studentWebUrl: URL;
  staffWebUrl: URL;
  providers: OidcProviders;
  states: Model<OidcState>;
  invites: IdentityInviteModel;
}

const portalSchema = z.enum(oidcPortals);
const operationSchema = z.enum(oidcOperations);
const flowLifetimeMs = 5 * 60_000;
const startSchema = z.object({
  portal: portalSchema,
  inviteCode: z.string().refine(isOpaqueToken).optional(),
  link: z.boolean().optional(),
  reauth: z.boolean().optional(),
}).strict().refine(({ inviteCode, link, reauth }) => Number(!!inviteCode) + Number(!!link) + Number(!!reauth) <= 1);

const rejected = () => new AppError(401, 'OIDC_FAILED', 'Could not complete provider sign-in.');
const portalMatches = (user: User, portal: OidcPortal) => portal === 'student' ? user.role === 'student' : user.role !== 'student';

function browserCookie(deps: OidcDependencies, provider: OidcProviderName, stateKey: string) {
  return {
    name: `${deps.secureCookies ? '__Host-' : ''}instiora_oidc_${stateKey}`,
    options: {
      httpOnly: true, secure: deps.secureCookies, sameSite: 'lax' as const,
      path: deps.secureCookies ? '/' : `/api/v1/identity/oidc/${provider}/callback`,
    },
  };
}

function cookieValue(req: Request, name: string) {
  const prefix = `${name}=`;
  const entries = req.headers.cookie?.split(';').map((value) => value.trim()).filter((value) => value.startsWith(prefix));
  return entries?.length === 1 ? entries[0]?.slice(prefix.length) : undefined;
}

function readState(query: URLSearchParams) {
  const fields = query.getAll('state');
  if (fields.length !== 1 || fields[0]!.length > 60) return;
  const [rawPortal, rawOperation, stateKey, ...extra] = fields[0]!.split('.');
  const portal = portalSchema.safeParse(rawPortal).data;
  const operation = operationSchema.safeParse(rawOperation).data;
  if (!portal || !operation || !stateKey || !isOpaqueToken(stateKey) || extra.length) return;
  return { state: fields[0]!, stateKey, portal, operation };
}

function redirectToPortal(
  deps: OidcDependencies, res: Response, portal: OidcPortal, operation: OidcOperation,
  outcome: 'signed-in' | 'linked' | 'reauthenticated' | 'failed',
) {
  const base = portal === 'student' ? deps.studentWebUrl : deps.staffWebUrl;
  const target = new URL(operation === 'signin' ? 'login' : 'profile', base);
  target.searchParams.set('oidc', outcome);
  res.redirect(303, target.href);
}

function identityFilter({ provider, subject, tenantId }: OidcIdentity): FilterQuery<User> {
  return { authProviders: { $elemMatch: { provider, subject, tenantId: tenantId ?? null } } };
}

function assertEligible(user: User | null, flow: OidcState, identity: OidcIdentity, policy: IdentityPolicy): asserts user is User {
  if (!user?.active || !portalMatches(user, flow.portal) ||
    (!identity.institutional && !policy.personalEmailRoles.includes(user.role))) {
    throw rejected();
  }
}

function looksLikeConflict(error: unknown) {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 11000;
}

async function addProviderLink(deps: OidcDependencies, user: User, identity: OidcIdentity, session: ClientSession) {
  const providerLink: AuthProviderLink = {
    provider: identity.provider, subject: identity.subject, tenantId: identity.tenantId,
    email: identity.email, institutional: identity.institutional, linkedAt: new Date(),
  };
  try {
    const update = await deps.models.User.updateOne({
      _id: user._id, instituteId: deps.instituteId, active: true, credentialVersion: user.credentialVersion,
      'authProviders.provider': { $ne: identity.provider },
    }, { $push: { authProviders: providerLink } }, { session, runValidators: true });
    if (update.modifiedCount !== 1) throw rejected();
  } catch (error) {
    if (looksLikeConflict(error)) throw rejected();
    throw error;
  }
}

async function rememberGoogleLinkClassification(deps: OidcDependencies, user: User, identity: OidcIdentity, session: ClientSession) {
  if (identity.provider !== 'google') return;
  const linked = user.authProviders.find(({ provider, subject }) => provider === 'google' && subject === identity.subject);
  if (!linked || (linked.institutional === identity.institutional && linked.email === identity.email)) return;
  await deps.models.User.updateOne({ _id: user._id, instituteId: deps.instituteId, ...identityFilter(identity) }, {
    $set: { 'authProviders.$.institutional': identity.institutional,
      ...(identity.email && { 'authProviders.$.email': identity.email }) },
    ...(!identity.email && { $unset: { 'authProviders.$.email': '' } }),
  }, { session });
}

function hasFreshProviderAuthentication(claims: Record<string, unknown>, flow: OidcState) {
  const authTime = claims.auth_time;
  return typeof authTime === 'number' && Number.isSafeInteger(authTime) &&
    authTime >= Math.floor(flow.createdAt.getTime() / 1000) && authTime <= Math.floor(Date.now() / 1000) + 5;
}

export function createOidcRouter(deps: OidcDependencies) {
  const router = Router();
  const { models, instituteId } = deps;

  function auditFailure(req: Request, res: Response, operation?: OidcOperation, userId?: Types.ObjectId) {
    const event = operation === 'link' ? 'identity_link_failed' : operation === 'reauth' ? 'identity_reauth_failed' : 'login_failed';
    return writeAudit(deps, res, event, userId).catch(() => {
      req.log?.error('Could not record OIDC rejection');
    });
  }

  router.post('/oidc/:provider/start', async (req, res) => {
    let operation: OidcOperation = 'signin';
    let userId: Types.ObjectId | undefined;
    try {
      const body = startSchema.safeParse(req.body);
      if (!body.success) throw new AppError(400, 'VALIDATION_ERROR', 'Enter valid sign-in options.');
      const { portal, inviteCode, link, reauth } = body.data;
      operation = link ? 'link' : reauth ? 'reauth' : 'signin';
      const provider = oidcProviderNameSchema.safeParse(req.params.provider).data;
      const adapter = provider && deps.providers[provider];
      if (!provider || !adapter || !(await getInstitute(deps)).settings[provider]?.enabled) {
        throw new AppError(404, 'PROVIDER_UNAVAILABLE', 'This sign-in method is unavailable.');
      }
      let proof: OidcState['proof'];
      if (operation !== 'signin') {
        const { user, claims } = await readAuthenticatedUser(deps, req);
        userId = user._id;
        res.locals.user = publicUser(user);
        requireExpectedActor(req, res, () => {});
        if (!portalMatches(user, portal) || user.mustChangePassword) throw unauthenticated();
        const providerLinked = user.authProviders?.some((entry) => entry.provider === provider);
        if (operation === 'link') {
          await requireRecentReauthentication(deps, claims);
          if (providerLinked) throw new AppError(409, 'PROVIDER_ALREADY_LINKED', 'This sign-in method is already linked.');
        } else if (!providerLinked) {
          throw rejected();
        }
        proof = { sessionId: claims.sessionId, userId: claims.userId, version: claims.version };
      }

      const stateKey = createOpaqueToken();
      const state = `${portal}.${operation}.${stateKey}`;
      const browser = createOpaqueToken();
      const verifier = createOpaqueToken();
      const nonce = createOpaqueToken();
      const authorization = await adapter.authorizationUrl({ state, verifier, nonce, reauth: operation === 'reauth' }).catch(() => {
        throw new AppError(503, 'PROVIDER_UNAVAILABLE', 'This sign-in method is temporarily unavailable.');
      });
      const createdAt = new Date();
      await deps.states.create({
        instituteId, provider, portal, operation, stateHash: digestToken(state), browserHash: digestToken(browser),
        verifier, nonce, createdAt, expiresAt: new Date(createdAt.getTime() + flowLifetimeMs),
        inviteHash: inviteCode ? digestToken(inviteCode) : undefined, proof,
      });
      const { name, options } = browserCookie(deps, provider, stateKey);
      res.set('Cache-Control', 'no-store').cookie(name, browser, { ...options, maxAge: flowLifetimeMs });
      res.json({ authorizationUrl: authorization.href });
    } catch (error) {
      await auditFailure(req, res, operation, userId);
      throw error;
    }
  });

  router.get('/oidc/:provider/callback', async (req, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    if (req.method !== 'GET') {
      await auditFailure(req, res);
      res.set('Allow', 'GET').sendStatus(405);
      return;
    }
    const queryAt = req.originalUrl.indexOf('?');
    const query = new URLSearchParams(queryAt === -1 ? '' : req.originalUrl.slice(queryAt + 1));
    const parsedState = readState(query);
    const provider = oidcProviderNameSchema.safeParse(req.params.provider).data;
    const adapter = provider && deps.providers[provider];
    let flow: OidcState | null = null;
    try {
      if (!parsedState || !provider || !adapter) throw rejected();
      const { state, stateKey, portal, operation } = parsedState;
      const { name, options } = browserCookie(deps, provider, stateKey);
      const browser = cookieValue(req, name);
      if (!browser || !isOpaqueToken(browser)) throw rejected();
      res.clearCookie(name, options);
      flow = await deps.states.findOneAndDelete({
        instituteId, provider, portal, operation, stateHash: digestToken(state), browserHash: digestToken(browser),
        expiresAt: { $gt: new Date() },
      }).select('+verifier +nonce +inviteHash +proof').lean();
      if (!flow || query.has('error') || query.getAll('code').length !== 1 || !query.get('code')) throw rejected();
      const { verifier, nonce } = flow;
      const claims = await adapter.exchange(query, { state, verifier, nonce }).catch(() => { throw rejected(); });
      const result = await finishFlow(flow, claims, res);
      if (result.cookies) setSessionCookies(res, deps.secureCookies, result.cookies);
      redirectToPortal(deps, res, portal, operation, result.outcome);
    } catch (error) {
      if (!(error instanceof AppError)) req.log?.error({ errorType: error instanceof Error ? error.name : typeof error }, 'OIDC callback failed');
      await auditFailure(req, res, flow?.operation ?? parsedState?.operation, flow?.proof && new Types.ObjectId(flow.proof.userId));
      redirectToPortal(deps, res, parsedState?.portal ?? 'student', parsedState?.operation ?? 'signin', 'failed');
    }
  });

  function finishFlow(flow: OidcState, claims: Record<string, unknown>, res: Response) {
    return models.connection.transaction(async (session) => {
      const { settings } = await lockIdentityPolicy(deps, session);
      const identity = readOidcIdentity(flow.provider, claims, settings);
      if (!identity || flow.expiresAt.getTime() <= Date.now()) throw rejected();

      if (flow.operation === 'signin') {
        const user = await signInUser(flow, identity, settings, res, session);
        const cookies = await startSession(deps, user, session, flow.provider);
        await writeAudit(deps, res, 'login', user._id, session);
        return { outcome: 'signed-in' as const, cookies };
      }

      const proof = flow.proof;
      if (!proof) throw rejected();
      const filter = flow.operation === 'reauth' ? identityFilter(identity) : {};
      const user = await models.User.findOne({ _id: proof.userId, instituteId, credentialVersion: proof.version, ...filter })
        .session(session).lean();
      assertEligible(user, flow, identity, settings);
      if (flow.operation === 'reauth') {
        if (!hasFreshProviderAuthentication(claims, flow)) throw rejected();
        await setRecentReauthentication(deps, proof, flow.provider, session);
        await rememberGoogleLinkClassification(deps, user, identity, session);
        await writeAudit(deps, res, 'identity_reauthenticated', user._id, session);
        return { outcome: 'reauthenticated' as const };
      }

      await requireRecentReauthentication(deps, proof, session);
      const { model, filter: sessionFilter } = activeSessionQuery(deps, proof);
      // Serialize with logout while preserving the reauthentication timestamp.
      const touched = await model.updateOne(sessionFilter, { $currentDate: { updatedAt: true } }, { session, timestamps: false });
      if (!touched.matchedCount) throw rejected();
      await addProviderLink(deps, user, identity, session);
      await writeAudit(deps, res, 'identity_linked', user._id, session);
      return { outcome: 'linked' as const };
    });
  }

  async function signInUser(flow: OidcState, identity: OidcIdentity, settings: IdentityPolicy, res: Response, session: ClientSession) {
    const linked = await models.User.findOne({ instituteId, ...identityFilter(identity) }).session(session).lean();
    if (linked) {
      if (flow.inviteHash) throw rejected();
      assertEligible(linked, flow, identity, settings);
      await rememberGoogleLinkClassification(deps, linked, identity, session);
      return linked;
    }

    let lookup: FilterQuery<User>;
    if (flow.inviteHash) {
      const redeemed = await consumeIdentityInvite(deps.invites, {
        instituteId, provider: flow.provider, tokenHash: flow.inviteHash, session,
      });
      if (!redeemed) throw rejected();
      lookup = { _id: redeemed.userId, email: redeemed.email ?? null };
    } else {
      if (!identity.lookupEmail) throw rejected();
      lookup = { email: identity.lookupEmail };
    }
    const user = await models.User.findOne({ instituteId, ...lookup }).session(session).lean();
    assertEligible(user, flow, identity, settings);
    await addProviderLink(deps, user, identity, session);
    await writeAudit(deps, res, 'identity_linked', user._id, session);
    return user;
  }

  return router;
}
