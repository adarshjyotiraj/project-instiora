import type { SignInMethodName } from '@instiora/shared';
import type { Request, Response } from 'express';
import type { ClientSession } from 'mongoose';
import type { RefreshSession, User } from '../models/auth.js';
import { type SessionDependencies, unauthenticated, writeAudit } from './context.js';
import {
  accessLifetimeSeconds,
  createOpaqueToken,
  digestToken,
  isOpaqueToken,
  readAccessToken,
  refreshLifetimeMs,
  signAccessToken,
} from './crypto.js';

const accessCookie = 'instiora_access';
const refreshCookie = 'instiora_refresh';
const accessPath = '/api';
const refreshPath = '/api/auth';

function readCookie(req: Request, name: string) {
  const prefix = `${name}=`;
  const matching = req.headers.cookie?.split(';').map((cookie) => cookie.trim())
    .filter((cookie) => cookie.startsWith(prefix));
  if (matching?.length === 1) {
    return matching[0]?.slice(prefix.length);
  }
}

async function readAccessCookie(deps: SessionDependencies, req: Request) {
  const token = readCookie(req, accessCookie);
  if (token) {
    return readAccessToken(token, new TextEncoder().encode(deps.jwtSecret), deps.instituteId.toString());
  }
}

function readRefreshCookie(req: Request) {
  const token = readCookie(req, refreshCookie);
  if (token && isOpaqueToken(token)) {
    return digestToken(token);
  }
}

export interface SessionCookies {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

function cookieOptions(secure: boolean) {
  return { httpOnly: true, secure, sameSite: 'strict' as const };
}

export function setSessionCookies(res: Response, secure: boolean, cookies: SessionCookies) {
  const options = cookieOptions(secure);
  res.cookie(accessCookie, cookies.accessToken, { ...options, path: accessPath, maxAge: accessLifetimeSeconds * 1000 });
  res.cookie(refreshCookie, cookies.refreshToken, { ...options, path: refreshPath, expires: cookies.expiresAt });
}

export function clearSessionCookies(res: Response, secure: boolean) {
  const options = cookieOptions(secure);
  res.clearCookie(accessCookie, { ...options, path: accessPath });
  res.clearCookie(refreshCookie, { ...options, path: refreshPath });
}

export function activeSessionQuery(
  { models, instituteId }: SessionDependencies,
  input: { sessionId: string; userId: string; version: number },
) {
  return {
    model: models.RefreshSession,
    filter: {
      _id: input.sessionId,
      instituteId,
      userId: input.userId,
      credentialVersion: input.version,
      expiresAt: { $gt: new Date() },
      revokedAt: null,
    },
  };
}

export async function activeSession(
  deps: SessionDependencies,
  input: { sessionId: string; userId: string; version: number },
  session?: ClientSession,
) {
  const { model, filter } = activeSessionQuery(deps, input);
  const query = model.findOne(filter).lean();
  return session ? query.session(session) : query;
}

function forSignInMethod(user: User, method: SignInMethodName | undefined): User {
  return method === undefined || method === 'password' ? user : { ...user, mustChangePassword: false };
}

export async function readAuthenticatedUser(deps: SessionDependencies, req: Request, includePassword = false) {
  const claims = await readAccessCookie(deps, req);
  if (!claims) {
    throw unauthenticated();
  }
  const query = deps.models.User.findOne({
    _id: claims.userId,
    instituteId: deps.instituteId,
    active: true,
    credentialVersion: claims.version,
  });
  if (includePassword) {
    query.select('+passwordHash');
  }
  const [user, session] = await Promise.all([query.lean(), activeSession(deps, claims)]);
  if (!user || !session) {
    throw unauthenticated();
  }
  return { user: forSignInMethod(user, session.method), claims };
}

async function issueCookies(
  deps: SessionDependencies,
  currentSession: RefreshSession,
  session: ClientSession,
): Promise<SessionCookies> {
  const refreshToken = createOpaqueToken();
  const expiresAt = currentSession.expiresAt;
  await deps.models.RefreshToken.create([{
    instituteId: deps.instituteId,
    sessionId: currentSession._id,
    tokenHash: digestToken(refreshToken),
    expiresAt,
  }], { session });
  const accessToken = await signAccessToken({
    tenantId: deps.instituteId.toString(),
    userId: currentSession.userId.toString(),
    sessionId: currentSession._id.toString(),
    version: currentSession.credentialVersion,
  }, new TextEncoder().encode(deps.jwtSecret));
  return { accessToken, refreshToken, expiresAt };
}

export async function startSession(
  deps: SessionDependencies, user: User, session: ClientSession, method: SignInMethodName = 'password',
) {
  const [record] = await deps.models.RefreshSession.create([{
    instituteId: deps.instituteId,
    userId: user._id,
    credentialVersion: user.credentialVersion,
    method,
    expiresAt: new Date(Date.now() + refreshLifetimeMs),
  }], { session });
  return issueCookies(deps, record!, session);
}

export async function rotateSession(deps: SessionDependencies, req: Request, res: Response) {
  const tokenHash = readRefreshCookie(req);
  if (!tokenHash) {
    throw unauthenticated();
  }
  const { models, instituteId } = deps;
  const result = await models.connection.transaction(async (session) => {
    const now = new Date();
    const token = await models.RefreshToken.findOne({
      instituteId, tokenHash, expiresAt: { $gt: now },
    }).session(session).lean();
    if (!token) {
      return;
    }
    const currentSession = await models.RefreshSession.findOne({
      _id: token.sessionId, instituteId, revokedAt: null, expiresAt: { $gt: now },
    }).session(session).lean();
    if (!currentSession) {
      return;
    }
    if (token.usedAt) {
      await models.RefreshSession.updateOne(
        { _id: currentSession._id, instituteId },
        { $set: { revokedAt: now } },
        { session },
      );
      await writeAudit(deps, res, 'refresh_reuse', currentSession.userId, session);
      return;
    }
    const user = await models.User.findOne({
      _id: currentSession.userId, instituteId, active: true, credentialVersion: currentSession.credentialVersion,
    }).session(session).lean();
    if (!user) {
      return;
    }
    await models.RefreshSession.updateOne(
      { _id: currentSession._id, instituteId },
      { $set: { lastRefreshedAt: now } },
      { session },
    );
    await models.RefreshToken.updateOne({ _id: token._id, instituteId }, { $set: { usedAt: now } }, { session });
    return { user: forSignInMethod(user, currentSession.method), cookies: await issueCookies(deps, currentSession, session) };
  });
  if (!result) {
    throw unauthenticated();
  }
  return result;
}

export async function logoutSession(deps: SessionDependencies, req: Request, res: Response) {
  const claims = await readAccessCookie(deps, req);
  const tokenHash = readRefreshCookie(req);
  if (!claims && !tokenHash) {
    return;
  }
  const { models, instituteId } = deps;
  await models.connection.transaction(async (session) => {
    const now = new Date();
    const refreshToken = tokenHash && await models.RefreshToken.findOne({
      instituteId, tokenHash, expiresAt: { $gt: now },
    }).session(session).lean();
    const sessionIds = [...new Set([
      ...(claims ? [claims.sessionId] : []),
      ...(refreshToken ? [refreshToken.sessionId.toString()] : []),
    ])];
    for (const sessionId of sessionIds) {
      const revoked = await models.RefreshSession.findOneAndUpdate(
        { _id: sessionId, instituteId, revokedAt: null, expiresAt: { $gt: now } },
        { $set: { revokedAt: now } },
        { session },
      ).lean();
      if (revoked) {
        await writeAudit(deps, res, 'logout', revoked.userId, session);
      }
    }
  });
}

export function revokeUserSessions({ models, instituteId }: SessionDependencies, user: User, session: ClientSession) {
  return models.RefreshSession.updateMany(
    { instituteId, userId: user._id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
    { session },
  );
}
