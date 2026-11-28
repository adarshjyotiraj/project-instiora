import {
  accountSchema, paginationSchema, profileUpdateSchema, studentCreateSchema, studentPageQuerySchema, studentUpdateSchema,
  type AcademicPage, type AcademicProfile, type Role,
} from '@instiora/shared';
import { Router } from 'express';
import type { ClientSession, Types } from 'mongoose';
import { hashPassword } from '../auth/crypto.js';
import type { User } from '../models/auth.js';
import {
  batchName, byId, pageOffset, parse, recordId, requireRecord, requireRole, uniqueWrite, type AcademicDependencies,
} from './access.js';
import type { Batch, StudentProfile } from './models.js';

function profileResponse(user: User, profile?: StudentProfile, batch?: Batch): AcademicProfile {
  return {
    id: user._id.toString(), username: user.username, displayName: user.displayName, role: user.role, email: user.email,
    batchId: profile?.batchId?.toString(), batchName: batch && batchName(batch), section: batch?.section, year: batch?.year,
    admissionNo: profile?.admissionNo, rollNo: profile?.rollNo, enrollmentId: profile?.enrollmentId, dob: profile?.dob,
    mobile: profile?.mobile, address: profile?.address, fatherName: profile?.fatherName, motherName: profile?.motherName,
    guardianName: profile?.guardianName, guardianMobile: profile?.guardianMobile,
  };
}

export function createAcademicPeopleRouter({ academics, models, instituteId }: AcademicDependencies) {
  const router = Router();
  const accountConflict = 'The username or email is already in use.';

  async function profilesFor(users: User[]) {
    if (users.length === 0) return [];
    const profiles = await academics.StudentProfile.find({
      instituteId, userId: { $in: users.map((user) => user._id) },
    }).lean();
    const profilesByUser = new Map(profiles.map((profile) => [profile.userId.toString(), profile]));
    const ids = profiles.flatMap(({ batchId }) => batchId ? [batchId] : []);
    const batchesById = byId(ids.length ? await academics.Batch.find({ instituteId, _id: { $in: ids } }).lean() : []);
    return users.map((user) => {
      const profile = profilesByUser.get(user._id.toString());
      return profileResponse(user, profile, profile?.batchId ? batchesById.get(profile.batchId.toString()) : undefined);
    });
  }

  async function requireBatch(batchId: string | null | undefined, session: ClientSession) {
    if (batchId) {
      requireRecord(await academics.Batch.exists({ _id: batchId, instituteId }).session(session), 'Batch');
    }
  }

  function storeProfile(userId: string | Types.ObjectId, fields: object, session: ClientSession) {
    const entries = Object.entries(fields);
    return academics.StudentProfile.updateOne({ instituteId, userId }, {
      $set: Object.fromEntries(entries.filter(([, value]) => value !== null)),
      $unset: Object.fromEntries(entries.filter(([, value]) => value === null).map(([field]) => [field, ''])),
    }, {
      session, upsert: true, runValidators: true,
    });
  }

  router.get('/profile', async (_req, res) => {
    const current = requireRole(res, 'student', 'teacher', 'admin', 'staff');
    const user = requireRecord(await models.User.findOne({ _id: current.id, instituteId, active: true }).lean(), 'Account');
    const [profile] = await profilesFor([user]);
    res.json(profile);
  });

  router.patch('/profile', async (req, res) => {
    const { id } = requireRole(res, 'student');
    const input = parse(profileUpdateSchema, req.body);
    const user = await academics.connection.transaction(async (session) => {
      const student = requireRecord(await models.User.findOne({
        _id: id, instituteId, active: true, role: 'student',
      }).session(session).lean(), 'Student');
      await storeProfile(student._id, input, session);
      return student;
    });
    const [profile] = await profilesFor([user]);
    res.json(profile);
  });

  router.get('/students', async (req, res) => {
    requireRole(res, 'admin');
    const { batchId, ...query } = parse(studentPageQuerySchema, req.query);
    const base = { instituteId, role: 'student' as const };
    let users: User[];
    let total: number;
    if (batchId) {
      const [page] = await models.User.aggregate<{ users: User[]; count: { total: number }[] }>([
        { $match: base },
        { $lookup: {
          from: academics.StudentProfile.collection.name,
          let: { id: '$_id' },
          pipeline: [
            { $match: { instituteId, batchId: recordId(batchId), $expr: { $eq: ['$userId', '$$id'] } } },
            { $project: { _id: 1 } },
          ],
          as: 'profile',
        } },
        { $match: { 'profile.0': { $exists: true } } },
        { $facet: {
          users: [
            { $sort: { displayName: 1, _id: 1 } }, { $skip: pageOffset(query) }, { $limit: query.limit },
            { $project: { displayName: 1, username: 1, role: 1, email: 1 } },
          ],
          count: [{ $count: 'total' }],
        } },
      ]);
      users = page?.users ?? [];
      total = page?.count[0]?.total ?? 0;
    } else {
      [users, total] = await Promise.all([
        models.User.find(base).sort({ displayName: 1, _id: 1 }).skip(pageOffset(query)).limit(query.limit).lean(),
        models.User.countDocuments(base),
      ]);
    }
    const response: AcademicPage<AcademicProfile> = { items: await profilesFor(users), ...query, total };
    res.json(response);
  });

  router.post('/students', async (req, res) => {
    requireRole(res, 'admin');
    const { displayName, username, email, password, ...studentFields } = parse(studentCreateSchema, req.body);
    const passwordHash = await hashPassword(password);
    const user = await uniqueWrite(() => academics.connection.transaction(async (session) => {
      await requireBatch(studentFields.batchId, session);
      const [student] = await models.User.create([{
        instituteId, role: 'student', displayName, username, email, passwordHash, mustChangePassword: true,
      }], { session });
      await academics.StudentProfile.create([{ instituteId, userId: student!._id, ...studentFields }], { session });
      return student!;
    }), accountConflict);
    const [profile] = await profilesFor([user]);
    res.status(201).json(profile);
  });

  router.patch('/students/:id', async (req, res) => {
    requireRole(res, 'admin');
    const { displayName, email, ...studentFields } = parse(studentUpdateSchema, req.body);
    const id = recordId(req.params.id);
    const filter = { _id: id, instituteId, role: 'student' as const };
    const user = await uniqueWrite(() => academics.connection.transaction(async (session) => {
      await requireBatch(studentFields.batchId, session);
      const student = requireRecord(await models.User.findOne(filter).session(session).lean(), 'Student');
      const emailChanged = email !== undefined && (email ?? undefined) !== student.email;
      const updated = displayName !== undefined || emailChanged
        ? requireRecord(await models.User.findOneAndUpdate(filter, {
          $set: { displayName, email: email ?? undefined },
          ...(emailChanged ? { $unset: { resetTokenHash: '', resetExpiresAt: '', ...(email === null && { email: '' }) } } : {}),
        }, { session, new: true, runValidators: true }).lean(), 'Student')
        : student;
      await storeProfile(id, studentFields, session);
      return updated;
    }), accountConflict);
    const [profile] = await profilesFor([user]);
    res.json(profile);
  });

  const teacherRole: Role = 'teacher';
  router.get('/teachers', async (req, res) => {
    requireRole(res, 'admin');
    const query = parse(paginationSchema, req.query);
    const filter = { instituteId, role: teacherRole };
    const [users, total] = await Promise.all([
      models.User.find(filter).sort({ displayName: 1, _id: 1 }).skip(pageOffset(query)).limit(query.limit).lean(),
      models.User.countDocuments(filter),
    ]);
    const response: AcademicPage<AcademicProfile> = { items: users.map((user) => profileResponse(user)), ...query, total };
    res.json(response);
  });

  router.post('/teachers', async (req, res) => {
    requireRole(res, 'admin');
    const { password, ...fields } = parse(accountSchema, req.body);
    const passwordHash = await hashPassword(password);
    const user = await uniqueWrite(() => models.User.create({
      instituteId, ...fields, role: teacherRole, passwordHash, mustChangePassword: true,
    }), accountConflict);
    res.status(201).json(profileResponse(user));
  });

  return router;
}
