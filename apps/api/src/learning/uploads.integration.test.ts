import type { LearningUploadTarget } from '@instiora/shared';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createConnection, Types, type Connection } from 'mongoose';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { S3Storage } from '../storage/s3.js';
import { createLearningAttachments, getLearningUploadModel } from './uploads.js';

const id = () => new Types.ObjectId().toHexString();
const instituteId = new Types.ObjectId();
const uploaderId = id();
const target: LearningUploadTarget = { kind: 'material', termId: id(), batchId: id(), subjectId: id() };
const file = { filename: 'Lecture notes.pdf', contentType: 'application/pdf', bytes: 42 };
const objects = new Set<string>();
const storage: S3Storage = {
  async createUpload({ key }) { return { url: 'https://storage.example.test', fields: { key } }; },
  async promote({ key }) { objects.add(key); },
  async createDownload({ key }) {
    if (!objects.has(key)) throw new Error('Object is missing');
    return `https://storage.example.test/${key}`;
  },
  async delete(key) { objects.delete(key); },
  close() {},
};

let replica: MongoMemoryReplSet;
let connection: Connection;
let Upload: ReturnType<typeof getLearningUploadModel>;
let attachments: ReturnType<typeof createLearningAttachments>;

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  connection = await createConnection(replica.getUri(), { serverSelectionTimeoutMS: 10_000 }).asPromise();
  Upload = getLearningUploadModel(connection);
  await Upload.init();
  attachments = createLearningAttachments({ instituteId, Upload, storage });
}, 180_000);

afterAll(async () => {
  await connection?.close();
  await replica?.stop();
});

async function start() {
  const { uploadId } = await attachments.start({ uploaderId, input: { target, ...file } });
  return uploadId;
}

async function complete(uploadId: string) {
  return attachments.complete({ uploadId, uploaderId, authorize: async () => {} });
}

function replace(attachmentIds: string[], resourceId: string, changes: {
  uploaderId?: string; target?: LearningUploadTarget;
} = {}) {
  return connection.transaction((session) => attachments.replace({ uploaderId, target, resourceId, attachmentIds, session, ...changes }));
}

it('requires the uploader and current class authorization to complete an upload', async () => {
  const uploadId = await start();
  await expect(attachments.complete({ uploadId, uploaderId: id(), authorize: async () => {} }))
    .rejects.toMatchObject({ status: 404 });
  const foreign = createLearningAttachments({ instituteId: new Types.ObjectId(), Upload, storage });
  await expect(foreign.complete({ uploadId, uploaderId, authorize: async () => {} }))
    .rejects.toMatchObject({ status: 404 });
  const revoked = new Error('Class access revoked');
  await expect(attachments.complete({ uploadId, uploaderId, authorize: async (storedTarget) => {
    expect(storedTarget).toEqual(target);
    throw revoked;
  } })).rejects.toThrow(revoked);
  await expect(replace([uploadId], id())).rejects.toMatchObject({ status: 422 });
  await expect(complete(uploadId)).resolves.toEqual({ id: uploadId, ...file });
  await expect(complete(uploadId)).resolves.toEqual({ id: uploadId, ...file });
});

it('binds finalized uploads only to their authorized resource and detaches removed files', async () => {
  const uploadId = await start();
  const resourceId = id();
  await complete(uploadId);
  await expect(replace([uploadId], resourceId, { uploaderId: id() })).rejects.toMatchObject({ status: 422 });
  await expect(replace([uploadId], resourceId, { target: { ...target, subjectId: id() } }))
    .rejects.toMatchObject({ status: 422 });
  await expect(replace([uploadId], resourceId)).resolves.toEqual([{ id: uploadId, ...file }]);
  await expect(replace([uploadId], resourceId, { uploaderId: id() })).resolves.toEqual([{ id: uploadId, ...file }]);
  await expect(replace([uploadId], id())).rejects.toMatchObject({ status: 422 });
  await expect(attachments.download({ kind: 'material', resourceId, attachmentId: uploadId })).resolves.toMatchObject({
    url: expect.stringMatching(/^https:\/\/storage.example.test\//),
  });
  const download = { kind: 'material' as const, resourceId, attachmentId: uploadId };
  await expect(attachments.download({ ...download, resourceId: id() })).rejects.toMatchObject({ status: 404 });
  await expect(attachments.download({ ...download, kind: 'assignment' })).rejects.toMatchObject({ status: 404 });
  const foreign = createLearningAttachments({ instituteId: new Types.ObjectId(), Upload, storage });
  await expect(foreign.download(download)).rejects.toMatchObject({ status: 404 });

  await expect(replace([], resourceId)).resolves.toEqual([]);
  await expect(attachments.download(download)).rejects.toMatchObject({ status: 404 });
  await expect(replace([uploadId], resourceId)).rejects.toMatchObject({ status: 422 });
  await attachments.sweep(new Date(Date.now() + 2 * 24 * 60 * 60 * 1000));
  expect(await Upload.exists({ _id: uploadId })).toBeNull();
});

it('rolls attachment claims back when the parent transaction aborts', async () => {
  const uploadId = await start();
  await complete(uploadId);
  const resourceId = id();
  const error = new Error('Parent write failed');
  await expect(connection.transaction(async (session) => {
    await attachments.replace({ uploaderId, target, resourceId, attachmentIds: [uploadId], session });
    throw error;
  })).rejects.toThrow(error);
  await expect(attachments.download({ kind: 'material', resourceId, attachmentId: uploadId }))
    .rejects.toMatchObject({ status: 404 });
  await expect(replace([uploadId], id())).resolves.toEqual([{ id: uploadId, ...file }]);
});
