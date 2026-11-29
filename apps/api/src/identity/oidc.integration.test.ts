import express, { type ErrorRequestHandler } from 'express';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createConnection, Types, type Connection } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { digestToken, hashPassword } from '../auth/crypto.js';
import { createAuthRouter } from '../auth/router.js';
import { AppError } from '../errors.js';
import { createAuthModels, type AuthModels } from '../models/auth.js';
import { getIdentityInviteModel, issueIdentityInvite, type IdentityInviteModel } from './invite.js';
import { createIdentityMethodsRouter } from './methods.js';
import type { OidcProvider } from './oidc-provider.js';
import { createOidcRouter } from './oidc-router.js';
import { createOidcStateModel } from './oidc-state.js';

const instituteId = new Types.ObjectId();
const tenantId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const microsoftId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const prefix = '/api/v1/identity';
const googlePath = `${prefix}/oidc/google`;
const microsoftPath = `${prefix}/oidc/microsoft`;
const emailDomain = 'college.edu';
const password = 'valid-example-passphrase';
const google = (subject: string, claims: Record<string, unknown> = {}) => ({
  sub: subject, iss: 'https://accounts.google.com', email_verified: true, hd: emailDomain, ...claims,
});

describe('OIDC', () => {
  let mongo: MongoMemoryReplSet;
  let connection: Connection;
  let models: AuthModels;
  let invites: IdentityInviteModel;
  let states: ReturnType<typeof createOidcStateModel>;
  let app: express.Express;
  const exchange = vi.fn<OidcProvider['exchange']>().mockResolvedValue({});
  const authorizationUrl = vi.fn(async ({ state }: { state: string }) => new URL(`https://provider.test/authorize?state=${state}`));

  beforeAll(async () => {
    mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    connection = await createConnection(mongo.getUri()).asPromise();
    models = createAuthModels(connection);
    states = createOidcStateModel(connection);
    invites = getIdentityInviteModel(connection);
    await Promise.all([models.initialize(), states.init(), invites.init()]);
    await models.Institute.create({ _id: instituteId, instituteId, name: 'College', settings: {
      google: { enabled: true }, microsoft: { enabled: true, allowedTenantIds: [tenantId] },
      allowedEmailDomains: [emailDomain],
    } });
    const deps = { models, instituteId, jwtSecret: 'ab'.repeat(32), secureCookies: false };
    const providers = { google: { authorizationUrl, exchange }, microsoft: { authorizationUrl, exchange } };
    app = express();
    app.use(express.json());
    app.use('/api/auth', await createAuthRouter({ ...deps, sendPasswordReset: async () => {} }));
    app.use(prefix, createOidcRouter({
      ...deps, providers, states, invites,
      studentWebUrl: new URL('http://localhost:5173/'), staffWebUrl: new URL('http://localhost:5174/staff/'),
    }));
    app.use(prefix, await createIdentityMethodsRouter({ ...deps, configuredProviders: new Set(['google', 'microsoft']) }));
    const errors: ErrorRequestHandler = (error, _req, res, next) => {
      if (!(error instanceof AppError)) return next(error);
      res.status(error.status).json({ code: error.code });
    };
    app.use(errors);
  });

  afterAll(async () => {
    await connection?.close();
    await mongo?.stop();
  });

  async function user(username: string, role: 'student' | 'staff' = 'student', temporaryPassword = false) {
    return models.User.create({ instituteId, role, username, displayName: username, email: `${username}@${emailDomain}`,
      passwordHash: await hashPassword(password), mustChangePassword: temporaryPassword });
  }

  async function begin(path: string, input: { portal: 'student' | 'staff'; inviteCode?: string; link?: boolean; reauth?: boolean }, cookie = '') {
    const result = await request(app).post(`${path}/start`).set('Cookie', cookie).send(input).expect(200);
    const state = new URL(result.body.authorizationUrl).searchParams.get('state')!;
    const [header] = result.headers['set-cookie'] as unknown as string[];
    expect(header).toBeDefined();
    expect(header).toContain('SameSite=Lax');
    expect(header).toContain(`Path=${path}/callback`);
    return { state, cookie: header!.split(';', 1)[0]! };
  }

  function callback(path: string, flow: { state: string; cookie: string }, cookie = flow.cookie) {
    return request(app).get(`${path}/callback`).query({ state: flow.state, code: 'code-from-provider' }).set('Cookie', cookie);
  }

  it('binds state to its provider and browser, and signs in an existing institutional user once', async () => {
    const account = await user('institutional', 'student', true);
    const flow = await begin(googlePath, { portal: 'student' });
    const record = await states.findOne({ stateHash: digestToken(flow.state) }).lean();
    expect(record?.browserHash).toBe(digestToken(flow.cookie.split('=')[1]!));
    const exchanges = exchange.mock.calls.length;
    await callback(googlePath, flow, '').expect(303).expect('Location', 'http://localhost:5173/login?oidc=failed');
    await callback(microsoftPath, flow).expect(303).expect('Location', 'http://localhost:5173/login?oidc=failed');
    expect(exchange).toHaveBeenCalledTimes(exchanges);
    exchange.mockResolvedValueOnce(google('institutional-sub', { email: account.email }));
    const results = await Promise.all([callback(googlePath, flow).expect(303), callback(googlePath, flow).expect(303)]);
    expect(results.map(({ headers }) => headers.location).sort()).toEqual([
      'http://localhost:5173/login?oidc=failed', 'http://localhost:5173/login?oidc=signed-in',
    ]);
    const result = results.find(({ headers }) => headers.location === 'http://localhost:5173/login?oidc=signed-in')!;
    const access = (result.headers['set-cookie'] as unknown as string[]).find((value) => value.startsWith('instiora_access='))!;
    expect(access).toContain('SameSite=Strict');
    await request(app).get('/api/auth/me').set('Cookie', access.split(';', 1)[0]!).expect(200).expect(({ body }) => {
      expect(body.user).toMatchObject({ id: account.id, mustChangePassword: false });
    });
    expect(await models.User.findById(account.id).lean()).toMatchObject({
      mustChangePassword: true, authProviders: [{ provider: 'google', subject: 'institutional-sub', institutional: true }],
    });
    expect(await models.RefreshSession.findOne({ userId: account._id }).lean()).toMatchObject({ method: 'google' });
    await callback(googlePath, flow).expect(303).expect('Location', 'http://localhost:5173/login?oidc=failed');
    expect(exchange).toHaveBeenCalledTimes(exchanges + 1);
  });

  it('resolves a linked account by subject when its verified provider email changes', async () => {
    const linked = await user('stable-subject');
    const other = await user('other-address');
    await models.User.updateOne({ _id: linked.id }, { $push: {
      authProviders: { provider: 'google', subject: 'stable', linkedAt: new Date() },
    } });
    const flow = await begin(googlePath, { portal: 'student' });
    exchange.mockResolvedValueOnce(google('stable', { email: other.email }));
    await callback(googlePath, flow).expect(303).expect('Location', 'http://localhost:5173/login?oidc=signed-in');
    expect(await models.RefreshSession.exists({ userId: linked._id })).toBeTruthy();
    expect(await models.RefreshSession.exists({ userId: other._id })).toBeNull();
    expect(await models.User.findById(linked.id).lean()).toMatchObject({
      authProviders: [{ subject: 'stable', institutional: true, email: other.email }],
    });

    const invalidDomain = await begin(googlePath, { portal: 'student' });
    exchange.mockResolvedValueOnce(google('stable', { email: 'stable-subject@other.edu', hd: 'other.edu' }));
    await callback(googlePath, invalidDomain).expect(303).expect('Location', 'http://localhost:5173/login?oidc=failed');
  });

  it('rejects a wrong-portal claim or personal email as an institutional account match', async () => {
    const account = await user('portal-role');
    const staffFlow = await begin(googlePath, { portal: 'staff' });
    exchange.mockResolvedValueOnce(google('wrong-portal', { email: account.email }));
    await callback(googlePath, staffFlow).expect(303).expect('Location', 'http://localhost:5174/staff/login?oidc=failed');
    const personalFlow = await begin(googlePath, { portal: 'student' });
    exchange.mockResolvedValueOnce(google('personal', { email: account.email, hd: undefined }));
    await callback(googlePath, personalFlow).expect(303).expect('Location', 'http://localhost:5173/login?oidc=failed');
    expect(await models.User.findById(account.id).lean()).toMatchObject({ authProviders: [] });
  });

  it('rolls back an invite on a wrong portal, then redeems it once for an allowed Microsoft tenant', async () => {
    const account = await user('invited-staff', 'staff');
    const issued = await connection.transaction((session) => issueIdentityInvite(invites, {
      instituteId, userId: account._id, username: account.username, email: account.email!, provider: 'microsoft',
      createdBy: account._id, channel: 'print',
    }, 7, session));
    const claims = { sub: 'invited-microsoft', iss: `https://login.microsoftonline.com/${tenantId}/v2.0`, tid: tenantId, oid: microsoftId };
    const wrongPortal = await begin(microsoftPath, { portal: 'student', inviteCode: issued.code });
    exchange.mockResolvedValueOnce(claims);
    await callback(microsoftPath, wrongPortal).expect(303).expect('Location', 'http://localhost:5173/login?oidc=failed');
    expect(await invites.findById(issued.invite.id).lean()).toMatchObject({ status: 'pending' });
    const rightPortal = await begin(microsoftPath, { portal: 'staff', inviteCode: issued.code });
    exchange.mockResolvedValueOnce(claims);
    await callback(microsoftPath, rightPortal).expect(303).expect('Location', 'http://localhost:5174/staff/login?oidc=signed-in');
    expect(await invites.findById(issued.invite.id).lean()).toMatchObject({ status: 'consumed' });
    const reusedInvite = await begin(microsoftPath, { portal: 'staff', inviteCode: issued.code });
    exchange.mockResolvedValueOnce({ ...claims, oid: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' });
    await callback(microsoftPath, reusedInvite).expect(303).expect('Location', 'http://localhost:5174/staff/login?oidc=failed');
  });

  it('uses a provider-agnostic printed invite for a student without a local email', async () => {
    const account = await models.User.create({ instituteId, role: 'student', username: 'printed-invite', displayName: 'Printed invite' });
    const issued = await connection.transaction((session) => issueIdentityInvite(invites, {
      instituteId, userId: account._id, username: account.username, provider: 'any', createdBy: account._id, channel: 'print',
    }, 7, session));
    const unverifiedFlow = await begin(googlePath, { portal: 'student', inviteCode: issued.code });
    exchange.mockResolvedValueOnce(google('printed-invite-unverified-sub', { email: 'invitee@college.edu', email_verified: false }));
    await callback(googlePath, unverifiedFlow).expect(303).expect('Location', 'http://localhost:5173/login?oidc=failed');
    expect(await invites.findById(issued.invite.id).lean()).toMatchObject({ status: 'pending' });
    const flow = await begin(googlePath, { portal: 'student', inviteCode: issued.code });
    exchange.mockResolvedValueOnce(google('printed-invite-sub', { email: 'invitee@gmail.com', hd: undefined }));
    await callback(googlePath, flow).expect(303).expect('Location', 'http://localhost:5173/login?oidc=signed-in');
    expect(await invites.findById(issued.invite.id).lean()).toMatchObject({ status: 'consumed' });
    expect(await models.User.findById(account.id).lean()).toMatchObject({
      authProviders: [{ provider: 'google', subject: 'printed-invite-sub', institutional: false, email: 'invitee@gmail.com' }],
    });
    expect(await models.RefreshSession.exists({ userId: account._id, method: 'google' })).toBeTruthy();

    const linkedFlow = await begin(googlePath, { portal: 'student' });
    exchange.mockResolvedValueOnce(google('printed-invite-sub', { email_verified: false, hd: undefined }));
    await callback(googlePath, linkedFlow).expect(303).expect('Location', 'http://localhost:5173/login?oidc=signed-in');
    const linked = await models.User.findById(account.id).lean();
    expect(linked?.authProviders[0]).toMatchObject({ subject: 'printed-invite-sub', institutional: false });
    expect(linked?.authProviders[0]).not.toHaveProperty('email');
  });

  it('audits a rejected provider sign-in start', async () => {
    const count = await models.AuditLog.countDocuments({ event: 'login_failed', userId: null });
    await request(app).post(`${googlePath}/start`).send({ portal: 'wrong' }).expect(400);
    expect(await models.AuditLog.countDocuments({ event: 'login_failed', userId: null })).toBe(count + 1);
  });

  it.each(['logout', 'proof expiry'])('rejects a self-link callback after %s', async (reason) => {
    const account = await user(`self-link-invalidated-${reason === 'logout' ? 'logout' : 'expiry'}`);
    const login = await request(app).post('/api/auth/login').send({ identifier: account.username, password, portal: 'student' }).expect(200);
    const [accessHeader] = login.headers['set-cookie'] as unknown as string[];
    const access = accessHeader!.split(';', 1)[0]!;
    await request(app).post(`${prefix}/reauth/password`).set('Cookie', access).send({ password }).expect(204);
    const link = await begin(googlePath, { portal: 'student', link: true }, access);
    if (reason === 'logout') {
      await request(app).post('/api/auth/logout').set('Cookie', access).expect(204);
    } else {
      await models.RefreshSession.updateOne({ userId: account._id }, {
        $set: { reauthenticatedAt: new Date(Date.now() - 6 * 60_000) },
      });
    }
    exchange.mockResolvedValueOnce(google('invalidated-link-sub', { email: account.email }));
    await callback(googlePath, link).expect(303).expect('Location', 'http://localhost:5173/profile?oidc=failed');
    expect(await models.User.findById(account.id).lean()).toMatchObject({ authProviders: [] });
    expect(await models.AuditLog.countDocuments({ event: 'identity_link_failed', userId: account._id })).toBe(1);
  });

  it('requires recent proof to link and matches the existing identity for fresh provider reauthentication', async () => {
    const account = await user('self-link');
    const login = await request(app).post('/api/auth/login').send({ identifier: account.username, password, portal: 'student' }).expect(200);
    const [accessHeader] = login.headers['set-cookie'] as unknown as string[];
    const access = accessHeader!.split(';', 1)[0]!;
    await request(app).post(`${googlePath}/start`).set('Cookie', access).send({ portal: 'student', link: true }).expect(403);
    expect(await models.AuditLog.countDocuments({ event: 'identity_link_failed', userId: account._id })).toBe(1);
    await request(app).post(`${prefix}/reauth/password`).set('Cookie', access).send({ password }).expect(204);
    const link = await begin(googlePath, { portal: 'student', link: true }, access);
    exchange.mockResolvedValueOnce(google('self-link-sub', { email: account.email }));
    await callback(googlePath, link).expect(303).expect('Location', 'http://localhost:5173/profile?oidc=linked');
    await models.RefreshSession.updateOne({ userId: account._id }, { $unset: { reauthenticatedAt: 1, reauthenticatedWith: 1 } });

    for (const [sub, auth_time] of [['self-link-sub', 1], ['wrong-sub', Math.floor(Date.now() / 1000)]]) {
      const reauth = await begin(googlePath, { portal: 'student', reauth: true }, access);
      exchange.mockResolvedValueOnce(google(String(sub), { email: account.email, auth_time }));
      await callback(googlePath, reauth).expect(303).expect('Location', 'http://localhost:5173/profile?oidc=failed');
    }
    expect(await models.RefreshSession.findOne({ userId: account._id }).lean()).not.toHaveProperty('reauthenticatedAt');
    const reauth = await begin(googlePath, { portal: 'student', reauth: true }, access);
    exchange.mockResolvedValueOnce(google('self-link-sub', { email: account.email, auth_time: Math.floor(Date.now() / 1000) }));
    await callback(googlePath, reauth).expect(303).expect('Location', 'http://localhost:5173/profile?oidc=reauthenticated');
    expect(await models.RefreshSession.findOne({ userId: account._id }).lean())
      .toMatchObject({ reauthenticatedWith: 'google' });
  });
});
