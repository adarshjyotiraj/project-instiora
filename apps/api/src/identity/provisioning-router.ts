import {
  normalizedEmailSchema, objectIdSchema, oidcProviderNames, paginationSchema, roleChangeSchema, type IdentityPolicy, type OidcProviderName,
} from '@instiora/shared';
import { Router, type Request, type Response } from 'express';
import { Types, type ClientSession } from 'mongoose';
import { z } from 'zod';
import { pageOffset, parse, recordId, requireRecord, requireRole, uniqueWrite, type AcademicDependencies } from '../academics/access.js';
import { unauthenticated, writeAudit } from '../auth/context.js';
import { createOpaqueToken, hashPassword } from '../auth/crypto.js';
import { activeSessionQuery, readAuthenticatedUser, revokeUserSessions } from '../auth/session.js';
import { AppError } from '../errors.js';
import type { User } from '../models/auth.js';
import {
  inviteChannels, inviteProviderChoices, inviteResponse, issueIdentityInvite, type IdentityInviteModel, type InviteProviderChoice,
} from './invite.js';
import type { IdentityInviteDelivery } from './invite-delivery.js';
import { lockIdentityPolicy, providerEnabled, requireRecentReauthentication } from './methods.js';
import { readRegistrationCsv, registrationRowLimit, registrationRowSchema, smsNumberSchema } from './provisioning-csv.js';
import { requireNoUpcomingClasses, requireRoleSignIn } from './role-change.js';

const providerSchema = z.enum(inviteProviderChoices);
const deliverySchema = z.object({ delivery: z.enum(inviteChannels), phone: smsNumberSchema.optional() }).strict();
const inviteSchema = deliverySchema.extend({ userId: objectIdSchema, provider: providerSchema.default('any') });
const reissueSchema = deliverySchema.extend({ provider: providerSchema.optional() });
const bulkSchema = z.object({ invites: z.array(z.unknown()).min(1).max(registrationRowLimit) }).strict();
const csv = z.string().min(1).max(200_000);
const registrationSchema = z.discriminatedUnion('credentials', [
  z.object({ csv, credentials: z.literal('none') }).strict(),
  z.object({ csv, credentials: z.literal('temporary_password') }).strict(),
  z.object({ csv, credentials: z.literal('invite'), provider: providerSchema.default('any'), delivery: deliverySchema.shape.delivery }).strict(),
]);
const emailSchema = z.object({ email: normalizedEmailSchema }).strict();
const usersQuerySchema = paginationSchema.extend({ search: z.string().trim().max(100).default('') });
const accountConflict = 'The username or email is already in use.';
const inviteConflict = 'This account already has a pending invite. Reissue it to change the sign-in provider or delivery channel.';
const inviteInactive = () => new AppError(409, 'INVITE_INACTIVE', 'This invite is no longer pending.');

export interface ProvisioningDependencies extends AcademicDependencies {
  invites: IdentityInviteModel;
  delivery: IdentityInviteDelivery;
  studentUrl: string | URL;
  staffUrl: string | URL;
  configuredProviders: ReadonlySet<OidcProviderName>;
}

function accountResponse({ _id, username, displayName, email, role, active }: User) {
  return { id: _id.toString(), username, displayName, email, role, active };
}

function requirePasswordPolicy(settings: IdentityPolicy) {
  if (!settings.passwordLoginEnabled) throw new AppError(403, 'PASSWORD_LOGIN_DISABLED', 'Password sign-in is disabled.');
}

function failedRow(code: string, message: string) {
  return { status: 'failed' as const, error: { code, message } };
}

type DeliveryOptions = z.infer<typeof deliverySchema>;
type IssuedInvite = Awaited<ReturnType<typeof issueIdentityInvite>>;
type FailedRow = ReturnType<typeof failedRow>;

export function createIdentityProvisioningRouter(deps: ProvisioningDependencies) {
  const router = Router();
  const { models, instituteId, academics, invites, delivery, configuredProviders } = deps;
  const transaction = <T>(callback: (session: ClientSession) => Promise<T>) => models.connection.transaction(callback);

  router.use((_req, res, next) => {
    requireRole(res, 'admin');
    next();
  });

  function adminId(res: Response) {
    return new Types.ObjectId(requireRole(res, 'admin').id);
  }

  function findInvite(id: unknown, session: ClientSession) {
    return invites.findOne({ instituteId, _id: recordId(id) }).session(session).lean();
  }

  async function stageInvite(
    settings: IdentityPolicy, user: User, input: DeliveryOptions & { provider: InviteProviderChoice },
    createdBy: Types.ObjectId, session: ClientSession,
  ) {
    const { provider, delivery: channel } = input;
    const available = (provider === 'any' ? oidcProviderNames : [provider])
      .filter((name) => providerEnabled(settings, configuredProviders, name));
    if (!available.length) {
      throw new AppError(409, 'PROVIDER_DISABLED', 'Enable a sign-in provider for this invitation.');
    }
    if (channel === 'email' && !user.email) {
      throw new AppError(400, 'EMAIL_REQUIRED', 'Set an email address for this account before choosing email delivery.');
    }
    if (available.every((name) => user.authProviders?.some((method) => method.provider === name))) {
      throw new AppError(409, 'PROVIDER_LINKED', 'This account already uses the available sign-in providers.');
    }
    return issueIdentityInvite(invites, {
      instituteId, userId: user._id, username: user.username, email: user.email, provider, createdBy, channel,
    }, settings.inviteTtlDays, session);
  }

  async function deliver(issued: IssuedInvite, user: User, options: DeliveryOptions) {
    const { invite, code } = issued;
    const url = new URL(user.role === 'student' ? deps.studentUrl : deps.staffUrl);
    url.hash = new URLSearchParams({ invite: code }).toString();
    const channel = options.delivery;
    if (channel === 'print') {
      return { invite: inviteResponse(invite), delivery: { channel, status: 'ready' as const, url: url.href, code } };
    }
    const send = delivery[channel];
    const to = channel === 'email' ? invite.email : options.phone;
    let status: 'sent' | 'failed' = 'failed';
    if (send && to) {
      try {
        await send({ to, url: url.href, expiresAt: invite.expiresAt });
        status = 'sent';
      } catch {
        // The invite is committed and can be reissued without retaining its original code.
      }
    }
    return { invite: inviteResponse(invite), delivery: { channel, status } };
  }

  function deliveryOptions(options: DeliveryOptions) {
    if (options.delivery === 'sms' && !options.phone) {
      throw new AppError(400, 'PHONE_REQUIRED', 'Enter the recipient’s international phone number for SMS delivery.');
    }
    return options;
  }

  function activeUser(userId: Types.ObjectId | string, session: ClientSession) {
    return models.User.findOne({ _id: userId, instituteId, active: true }).session(session).lean();
  }

  async function revokePendingInvites(userId: Types.ObjectId, session: ClientSession) {
    await invites.updateMany({ instituteId, userId, status: 'pending' }, {
      $set: { status: 'revoked', revokedAt: new Date() },
    }, { session });
  }

  async function issue(input: z.infer<typeof inviteSchema>, res: Response) {
    const options = deliveryOptions(input);
    return uniqueWrite(() => transaction(async (session) => {
      const { settings } = await lockIdentityPolicy(deps, session);
      const user = requireRecord(await activeUser(input.userId, session), 'Account');
      const actor = adminId(res);
      const issued = await stageInvite(settings, user, input, actor, session);
      await writeAudit(deps, res, 'identity_invite_issued', actor, session, { entityId: issued.invite._id });
      return { issued, user, options };
    }), inviteConflict);
  }

  router.get('/users', async (req, res) => {
    const { search, ...page } = parse(usersQuerySchema, req.query);
    const match = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const filter = {
      instituteId,
      ...(search && { $or: [{ displayName: match }, { username: match }, { email: match }] }),
    };
    const [users, total] = await Promise.all([
      models.User.find(filter).sort({ displayName: 1, _id: 1 }).skip(pageOffset(page)).limit(page.limit).lean(),
      models.User.countDocuments(filter),
    ]);
    res.json({ items: users.map(accountResponse), ...page, total });
  });

  router.get('/invites', async (req, res) => {
    const page = parse(paginationSchema, req.query);
    const [items, total] = await Promise.all([
      invites.find({ instituteId }).sort({ createdAt: -1, _id: -1 }).skip(pageOffset(page)).limit(page.limit).lean(),
      invites.countDocuments({ instituteId }),
    ]);
    res.json({ invites: items.map(inviteResponse), ...page, total });
  });

  router.post('/invites', async (req, res) => {
    const { issued, user, options } = await issue(parse(inviteSchema, req.body), res);
    res.status(201).json(await deliver(issued, user, options));
  });

  router.post('/invites/bulk', async (req, res) => {
    const input = parse(bulkSchema, req.body);
    const results = await prepareRows(input.invites.entries(), req.log, (row) => issue(parse(inviteSchema, row), res));
    res.json({ results: await finishDeliveries(results, async ({ position: index, result }) => 'issued' in result
      ? { index, status: 'issued', ...await deliver(result.issued, result.user, result.options) }
      : { index, ...result }) });
  });

  router.post('/invites/:inviteId/reissue', async (req, res) => {
    const input = parse(reissueSchema, req.body);
    const options = deliveryOptions(input);
    const { issued, user } = await uniqueWrite(() => transaction(async (session) => {
      const { settings } = await lockIdentityPolicy(deps, session);
      const prior = requireRecord(await findInvite(req.params.inviteId, session), 'Invite');
      if (prior.status !== 'pending') throw inviteInactive();
      const user = requireRecord(await activeUser(prior.userId, session), 'Account');
      await invites.updateOne({ _id: prior._id, instituteId, status: 'pending' }, {
        $set: { status: 'revoked', revokedAt: new Date() },
      }, { session });
      const actor = adminId(res);
      const issued = await stageInvite(settings, user, { ...options, provider: input.provider ?? prior.provider }, actor, session);
      await writeAudit(deps, res, 'identity_invite_reissued', actor, session, { entityId: issued.invite._id });
      return { issued, user };
    }), inviteConflict);
    res.status(201).json(await deliver(issued, user, options));
  });

  router.post('/invites/:inviteId/revoke', async (req, res) => {
    const invite = await transaction(async (session) => {
      const prior = requireRecord(await findInvite(req.params.inviteId, session), 'Invite');
      if (prior.status !== 'pending' || prior.expiresAt.getTime() <= Date.now()) throw inviteInactive();
      const revoked = requireRecord(await invites.findOneAndUpdate({ _id: prior._id, instituteId, status: 'pending' }, {
        $set: { status: 'revoked', revokedAt: new Date() },
      }, { session, new: true }).lean(), 'Invite');
      await writeAudit(deps, res, 'identity_invite_revoked', adminId(res), session, { entityId: prior._id });
      return revoked;
    });
    res.json({ invite: inviteResponse(invite) });
  });

  router.post('/registration/csv', async (req, res) => {
    const input = parse(registrationSchema, req.body);
    const rows = readRegistrationCsv(input.csv).map(({ row, values }) => [row, values] as const);
    const results = await prepareRows(rows, req.log, async (values) => {
      if (!values) throw new AppError(400, 'INVALID_CSV_ROW', 'The number of fields does not match the header.');
      const { admissionNumber, batchId, phone, ...account } = parse(registrationRowSchema, values);
      const options = input.credentials === 'invite'
        ? deliveryOptions({ delivery: input.delivery, phone: input.delivery === 'sms' && phone ? parse(smsNumberSchema, phone) : undefined })
        : undefined;
      const temporaryPassword = input.credentials === 'temporary_password' ? createOpaqueToken() : undefined;
      const passwordHash = temporaryPassword ? await hashPassword(temporaryPassword) : undefined;
      const registered = await uniqueWrite(() => transaction(async (session) => {
        const { settings } = await lockIdentityPolicy(deps, session);
        if (temporaryPassword) requirePasswordPolicy(settings);
        if (account.role !== 'student' && (batchId || admissionNumber)) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Batch and admission number apply to student accounts.');
        }
        if (batchId) requireRecord(await academics.Batch.exists({ instituteId, _id: batchId }).session(session), 'Batch');
        const [user] = await models.User.create([{
          instituteId, ...account, passwordHash, mustChangePassword: Boolean(temporaryPassword),
        }], { session });
        if (account.role === 'student') {
          await academics.StudentProfile.create([{
            instituteId, userId: user!._id, admissionNo: admissionNumber, batchId, mobile: phone,
          }], { session });
        }
        const actor = adminId(res);
        const issued = input.credentials === 'invite' && options
          ? await stageInvite(settings, user!, { ...options, provider: input.provider }, actor, session)
          : undefined;
        if (issued) await writeAudit(deps, res, 'identity_invite_issued', actor, session, { entityId: issued.invite._id });
        await writeAudit(deps, res, 'identity_registration_csv', actor, session, { entityId: user!._id });
        return { user: user!, issued };
      }), accountConflict);
      return { ...registered, temporaryPassword, options };
    });
    res.json({ results: await finishDeliveries(results, async ({ position: row, result }) => {
      if (!('user' in result)) return { row, ...result };
      const { user, issued, options, temporaryPassword } = result;
      return {
        row, status: 'registered', userId: user._id.toString(), username: user.username, temporaryPassword,
        ...(issued && options && await deliver(issued, user, options)),
      };
    }) });
  });

  router.patch('/users/:userId/email', async (req, res) => {
    const { email } = parse(emailSchema, req.body);
    const filter = { instituteId, _id: recordId(req.params.userId), active: true, role: 'student' as const };
    const user = await uniqueWrite(() => transaction(async (session) => {
      // Lock the institute as invite issuance does so an invite cannot retain the old address.
      await lockIdentityPolicy(deps, session);
      const current = requireRecord(await models.User.findOne(filter).session(session).lean(), 'Student');
      if (email === current.email) return current;
      const updated = requireRecord(await models.User.findOneAndUpdate(filter, {
        $set: { email }, $unset: { resetTokenHash: '', resetExpiresAt: '' }, $inc: { credentialVersion: 1 },
      }, { session, new: true, runValidators: true }).lean(), 'Student');
      await revokeUserSessions(deps, updated, session);
      await revokePendingInvites(updated._id, session);
      await writeAudit(deps, res, 'identity_email_changed', adminId(res), session, { studentId: updated._id });
      return updated;
    }), accountConflict);
    res.json({ user: accountResponse(user) });
  });

  router.patch('/users/:userId/role', async (req, res) => {
    const { role } = parse(roleChangeSchema, req.body);
    const userId = recordId(req.params.userId);
    const { claims } = await readAuthenticatedUser(deps, req);
    if (userId.equals(claims.userId)) {
      throw new AppError(409, 'OWN_ROLE_CHANGE', 'Ask another administrator to change your account role.');
    }

    const user = await transaction(async (session) => {
      const { settings } = await lockIdentityPolicy(deps, session);
      const actor = await models.User.exists({
        instituteId, _id: claims.userId, credentialVersion: claims.version, active: true, role: 'admin',
      }).session(session);
      if (!actor) throw unauthenticated();
      await requireRecentReauthentication(deps, claims, session);
      const { model, filter: sessionFilter } = activeSessionQuery(deps, claims);
      // Serialize a privileged write with logout, which can revoke the proof independently of the institute lock.
      const touched = await model.updateOne(sessionFilter, { $currentDate: { updatedAt: true } }, { session, timestamps: false });
      if (!touched.matchedCount) throw unauthenticated();

      const filter = { _id: userId, instituteId, active: true };
      const target = requireRecord(await models.User.findOne(filter).select('+passwordHash').session(session).lean(), 'Account');
      if (target.role === 'student') {
        throw new AppError(409, 'STUDENT_ROLE_CHANGE', 'Student accounts must keep their student role.');
      }
      if (target.role === role) return target;
      requireRoleSignIn(target, role, settings, configuredProviders);
      if (target.role === 'teacher') await requireNoUpcomingClasses(deps, userId, session);

      const updated = requireRecord(await models.User.findOneAndUpdate({ ...filter, role: target.role }, {
        $set: { role }, $unset: { resetTokenHash: '', resetExpiresAt: '' }, $inc: { credentialVersion: 1 },
      }, { session, new: true, runValidators: true }).lean(), 'Account');
      await revokeUserSessions(deps, updated, session);
      await revokePendingInvites(userId, session);
      await writeAudit(deps, res, 'identity_role_changed', actor._id, session, { entityId: userId, previousRole: target.role, newRole: role });
      return updated;
    });
    res.json({ user: accountResponse(user) });
  });

  router.post('/users/:userId/reset-password', async (req, res) => {
    const userId = recordId(req.params.userId);
    const temporaryPassword = createOpaqueToken();
    const passwordHash = await hashPassword(temporaryPassword);
    await transaction(async (session) => {
      const { settings } = await lockIdentityPolicy(deps, session);
      requirePasswordPolicy(settings);
      const user = requireRecord(await models.User.findOneAndUpdate({ _id: userId, instituteId, active: true }, {
        $set: { passwordHash, mustChangePassword: true, failedLoginCount: 0, lockedUntil: null },
        $unset: { resetTokenHash: '', resetExpiresAt: '' }, $inc: { credentialVersion: 1 },
      }, { session, new: true, runValidators: true }).lean(), 'Account');
      await revokeUserSessions(deps, user, session);
      await writeAudit(deps, res, 'identity_password_reset', adminId(res), session, { entityId: user._id });
    });
    res.json({ temporaryPassword });
  });

  return router;
}

async function prepareRows<T, U>(rows: Iterable<readonly [number, T]>, log: Request['log'], prepare: (row: T) => Promise<U>) {
  const results: { position: number; result: U | FailedRow }[] = [];
  let interrupted = false;
  for (const [position, row] of rows) {
    if (interrupted) {
      results.push({ position, result: failedRow('NOT_PROCESSED', 'An earlier row could not be confirmed. Submit this row again.') });
      continue;
    }
    try {
      results.push({ position, result: await prepare(row) });
    } catch (error) {
      if (error instanceof AppError && error.status < 500) {
        results.push({ position, result: failedRow(error.code, error.message) });
        continue;
      }
      log?.error({ position, errorType: error instanceof Error ? error.name : typeof error }, 'Identity provisioning interrupted');
      results.push({ position, result: failedRow('PROVISIONING_UNCONFIRMED', 'Check the account and invitations before retrying this row.') });
      interrupted = true;
    }
  }
  return results;
}

async function finishDeliveries<T, U>(rows: T[], finish: (row: T) => Promise<U>) {
  const results: U[] = [];
  const parallelDeliveries = 8;
  for (let start = 0; start < rows.length; start += parallelDeliveries) {
    results.push(...await Promise.all(rows.slice(start, start + parallelDeliveries).map(finish)));
  }
  return results;
}
