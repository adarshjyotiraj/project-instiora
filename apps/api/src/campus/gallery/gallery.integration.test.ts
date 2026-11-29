import { Router } from 'express';
import { MemoryStore } from 'express-rate-limit';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createConnection, Types, type Connection } from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from '../../app.js';
import { hashPassword } from '../../auth/crypto.js';
import { createAuthRouter, createRequireAuth, requireExpectedActor } from '../../auth/router.js';
import { parseEnv } from '../../env.js';
import { AppError } from '../../errors.js';
import { createAuthModels } from '../../models/auth.js';
import { createLogger } from '../../observability.js';
import type { S3Storage } from '../../storage/s3.js';
import { createCampusAccess } from '../access.js';
import { createCampusModels } from '../models.js';
import { galleryStorageKeys } from './objects.js';
import { createGalleryRouter } from './router.js';

const instituteId = new Types.ObjectId();
const foreignInstituteId = new Types.ObjectId();
const password = 'campus-gallery-test-password';
const origin = 'http://localhost:5173';
const api = '/api/v1/campus/gallery/albums';
const config = parseEnv({
  NODE_ENV: 'test', MONGODB_URI: 'mongodb://localhost/erp', REDIS_URL: 'redis://localhost:6379',
  TENANT_INSTITUTE_ID: instituteId.toString(), JWT_SECRET: '9e'.repeat(32), COOKIE_SECURE: 'false',
  WEB_ORIGINS: origin, STUDENT_WEB_URL: origin, STAFF_WEB_URL: `${origin}/staff/`, LOG_LEVEL: 'silent',
});
const albumInput = { title: 'Campus open day', description: 'Photo collection', published: false };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQzfn6HwAExgKGDHhfagAAAABJRU5ErkJggg==', 'base64');
const photoInput = { alt: 'Open day poster', contentType: 'image/png', bytes: png.length };
const staging = new Map<string, Buffer>();
const objects = new Map<string, Buffer>();
const promote = vi.fn<S3Storage['promote']>(async ({ stagingKey, key, prefix }) => {
  if (objects.has(key)) return;
  const bytes = staging.get(stagingKey);
  if (!bytes) throw new AppError(409, 'UPLOAD_MISSING', 'Upload the file first.');
  prefix?.validate(bytes.subarray(0, prefix.bytes));
  objects.set(key, bytes);
});
const createDownload = vi.fn<S3Storage['createDownload']>(async ({ key }) => {
  if (!objects.has(key)) throw new Error('Final object is missing');
  return `https://storage.example.test/${key}`;
});
const storage: S3Storage = {
  async createUpload({ key, contentType }) { return { url: 'https://storage.example.test', fields: { key, 'Content-Type': contentType } }; },
  promote, createDownload,
  async delete(key) { objects.delete(key); staging.delete(key); },
  close() {},
};

let replica: MongoMemoryReplSet;
let connection: Connection;
let app: ReturnType<typeof createApp>;
let campus: ReturnType<typeof createCampusModels>;
let models: ReturnType<typeof createAuthModels>;
let foreignAlbumId: string;
let foreignPhotoId: string;

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  connection = await createConnection(replica.getUri(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  models = createAuthModels(connection);
  campus = createCampusModels(connection);
  await Promise.all([models.initialize(), campus.initialize()]);
  await models.Institute.create([
    { _id: instituteId, instituteId, name: 'Institute A' },
    { _id: foreignInstituteId, instituteId: foreignInstituteId, name: 'Institute B' },
  ]);
  const passwordHash = await hashPassword(password);
  const users = await models.User.create([
    { username: 'gallery.admin', displayName: 'Gallery Admin', role: 'admin' },
    { username: 'gallery.other-admin', displayName: 'Other Admin', role: 'admin' },
    { username: 'gallery.student', displayName: 'Gallery Student', role: 'student' },
    { username: 'gallery.staff', displayName: 'Gallery Staff', role: 'staff' },
  ].map((account) => ({ instituteId, passwordHash, mustChangePassword: false, ...account })));
  const foreign = await campus.GalleryAlbum.create({ ...albumInput, instituteId: foreignInstituteId, published: true });
  foreignAlbumId = foreign._id.toHexString();
  const foreignPhoto = await campus.GalleryPhoto.create({
    ...photoInput, instituteId: foreignInstituteId, albumId: foreign._id, uploaderId: users[0]!._id, completedAt: new Date(),
  });
  foreignPhotoId = foreignPhoto._id.toHexString();
  const session = { instituteId, models, jwtSecret: config.JWT_SECRET };
  const campusRouter = Router();
  campusRouter.use(createRequireAuth(session), requireExpectedActor);
  campusRouter.use('/gallery', createGalleryRouter({ ...session, campus, storage, gate: createCampusAccess({ instituteId, campus }).gate }));
  app = createApp({
    config, logger: createLogger(config), checkReadiness: async () => true,
    createRateLimitStore: () => new MemoryStore(), passwordLoginLimit: 100,
    auth: await createAuthRouter({ ...session, secureCookies: false, sendPasswordReset: async () => {} }),
    campus: campusRouter,
  });
}, 180_000);

afterAll(async () => {
  await connection?.close();
  await replica?.stop();
});

async function signIn(identifier: string) {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ identifier: `gallery.${identifier}`, password }).expect(200);
  return agent;
}

it('shows paginated published albums within the tenant and restricts editing to admins', async () => {
  const [admin, student, staff] = await Promise.all([signIn('admin'), signIn('student'), signIn('staff')]);
  await request(app).get(api).expect(401);
  await staff.post(api).send(albumInput).expect(403);
  await admin.post(api).send({ ...albumInput, title: ' ' }).expect(400);
  await student.get(`${api}?limit=101`).expect(400);
  const { body: draft } = await admin.post(api).send(albumInput).expect(201);
  const { body: published } = await admin.post(api).send({ ...albumInput, title: 'Graduation', published: true }).expect(201);
  expect((await student.get(api).expect(200)).body).toMatchObject({ total: 1, items: [{ id: published.id }] });
  expect((await staff.get(api).expect(200)).body.items).toMatchObject([{ id: published.id }]);
  expect((await admin.get(`${api}?page=2&limit=1`).expect(200)).body)
    .toMatchObject({ page: 2, limit: 1, total: 2, items: [{ id: draft.id }] });

  await student.get(`${api}/${draft.id}/photos`).expect(404);
  await admin.get(`${api}/${foreignAlbumId}/photos`).expect(404);
  await admin.get(`${api}/${foreignAlbumId}/photos/${foreignPhotoId}/image`).expect(404);
  await admin.patch(`${api}/${foreignAlbumId}`).send({ ...albumInput, revision: 0 }).expect(404);
  await student.patch(`${api}/${draft.id}`).send({ ...albumInput, revision: 0 }).expect(403);
  await admin.patch(`${api}/${draft.id}`).send({ ...albumInput, published: true, revision: 0 }).expect(200);
  await admin.patch(`${api}/${draft.id}`).send({ ...albumInput, revision: 0 }).expect(409);
  expect((await student.get(`${api}/${draft.id}/photos`).expect(200)).body).toMatchObject({ total: 0, items: [] });

  await campus.InstituteModule.create({ instituteId, module: 'gallery', enabled: false });
  try {
    const { body } = await student.get(api).expect(404);
    expect(body.error.code).toBe('CAMPUS_MODULE_DISABLED');
    await admin.post(api).send(albumInput).expect(404);
  } finally {
    await campus.InstituteModule.deleteOne({ instituteId, module: 'gallery' });
  }
});

it('validates typed uploads, completes once, and removes images from public album access', async () => {
  const [admin, otherAdmin, student] = await Promise.all([signIn('admin'), signIn('other-admin'), signIn('student')]);
  const { body: album } = await admin.post(api).send(albumInput).expect(201);
  const uploads = `${api}/${album.id}/photos`;
  await student.post(uploads).send(photoInput).expect(403);
  await admin.post(uploads).send({ ...photoInput, contentType: 'image/svg+xml' }).expect(400);
  await admin.post(`${api}/${foreignAlbumId}/photos`).send(photoInput).expect(404);
  const { body: form } = await admin.post(uploads).send(photoInput).expect(201);
  const photoId = new Types.ObjectId(form.uploadId);
  const { key, stagingKey } = galleryStorageKeys(instituteId, photoId);
  expect(form.fields).toEqual({ key: stagingKey, 'Content-Type': 'image/png' });
  const photo = `${uploads}/${form.uploadId}`;
  await otherAdmin.post(`${photo}/complete`).expect(404);
  await admin.post(`${photo}/complete`).expect(409);
  await admin.get(`${photo}/image`).expect(404);
  staging.set(stagingKey, Buffer.alloc(png.length, 1));
  expect((await admin.post(`${photo}/complete`).expect(422)).body.error.code).toBe('INVALID_GALLERY_IMAGE');
  expect((await admin.get(uploads).expect(200)).body.items).toEqual([]);
  staging.set(stagingKey, png);
  const [left, right] = await Promise.all([
    admin.post(`${photo}/complete`).expect(200), admin.post(`${photo}/complete`).expect(200),
  ]);
  expect(left.body).toEqual({ id: form.uploadId, alt: photoInput.alt });
  expect(right.body).toEqual(left.body);
  const promoteCount = promote.mock.calls.length;
  await admin.post(`${photo}/complete`).expect(200);
  expect(promote).toHaveBeenCalledTimes(promoteCount);
  expect(await models.AuditLog.countDocuments({ instituteId, event: 'gallery_photo_added', entityId: photoId })).toBe(1);
  await student.get(`${photo}/image`).expect(404);

  const { body: second } = await admin.post(uploads).send({ ...photoInput, alt: 'Second poster' }).expect(201);
  staging.set(second.fields.key, png);
  await admin.post(`${uploads}/${second.uploadId}/complete`).expect(200);
  await admin.patch(`${api}/${album.id}`).send({ ...albumInput, published: true, revision: 0 }).expect(200);
  expect((await student.get(`${uploads}?limit=1&page=2`).expect(200)).body)
    .toMatchObject({ page: 2, limit: 1, total: 2, items: [{ id: second.uploadId, alt: 'Second poster' }] });
  await student.get(`${photo}/image`).expect(200, { url: `https://storage.example.test/${key}` });
  expect(createDownload).toHaveBeenCalledWith({ key, imageType: 'image/png', expiresIn: 60 });
  await student.delete(photo).expect(403);
  await admin.delete(photo).expect(204);
  await admin.delete(photo).expect(204);
  expect(await models.AuditLog.countDocuments({ instituteId, event: 'gallery_photo_removed', entityId: photoId })).toBe(1);
  await student.get(`${photo}/image`).expect(404);
  await admin.post(`${photo}/complete`).expect(409);
  expect((await student.get(uploads).expect(200)).body.items).toEqual([{ id: second.uploadId, alt: 'Second poster' }]);
});
