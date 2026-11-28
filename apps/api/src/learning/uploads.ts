import {
  learningAttachmentKinds, learningUploadCreateSchema, learningUploadTargetSchema, objectIdSchema,
  type AuthUser, type LearningAttachment, type LearningAttachmentKind, type LearningUploadCreate,
  type LearningUploadForm, type LearningUploadTarget,
} from '@instiora/shared';
import { Router, type Response } from 'express';
import { Schema, Types, type ClientSession, type Connection, type Model } from 'mongoose';
import type { Logger } from 'pino';
import { parse } from '../academics/access.js';
import type { SessionDependencies } from '../auth/context.js';
import { createRequireAuth, requireExpectedActor } from '../auth/router.js';
import { AppError } from '../errors.js';
import type { S3Storage } from '../storage/s3.js';

const uploadGrantSeconds = 10 * 60;
const downloadGrantSeconds = 60;
const unboundLifetimeMs = 24 * 60 * 60 * 1000;
const cleanupGraceMs = 5 * 60 * 1000;

interface UploadRecord {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
  uploaderId: Types.ObjectId;
  target: LearningUploadTarget;
  filename: string;
  contentType: string;
  bytes: number;
  completedAt?: Date;
  resourceId?: Types.ObjectId;
  expiresAt?: Date;
}

const targetSchema = new Schema<LearningUploadTarget>({
  kind: { type: String, enum: learningAttachmentKinds, required: true },
  termId: { type: String, required: true },
  batchId: { type: String, required: true },
  subjectId: { type: String, required: true },
  assignmentId: String,
}, { _id: false, id: false });

const uploadSchema = new Schema<UploadRecord>({
  instituteId: { type: Schema.Types.ObjectId, required: true },
  uploaderId: { type: Schema.Types.ObjectId, required: true },
  target: { type: targetSchema, required: true },
  filename: { type: String, required: true },
  contentType: { type: String, required: true },
  bytes: { type: Number, required: true },
  completedAt: Date,
  resourceId: Schema.Types.ObjectId,
  expiresAt: Date,
});
uploadSchema.index({ instituteId: 1, 'target.kind': 1, resourceId: 1 });
uploadSchema.index({ instituteId: 1, expiresAt: 1 });

export function getLearningUploadModel(connection: Connection) {
  return (connection.models.LearningUpload as Model<UploadRecord> | undefined)
    ?? connection.model<UploadRecord>('LearningUpload', uploadSchema);
}

interface ReplaceInput {
  uploaderId: string;
  target: LearningUploadTarget;
  resourceId: string;
  attachmentIds: string[];
  session: ClientSession;
}
interface DownloadInput { kind: LearningAttachmentKind; resourceId: string; attachmentId: string }

export interface LearningAttachments {
  replace(input: ReplaceInput): Promise<LearningAttachment[]>;
  download(input: DownloadInput): Promise<{ url: string }>;
}

function describeAttachment({ _id, filename, contentType, bytes }: UploadRecord): LearningAttachment {
  return { id: _id.toHexString(), filename, contentType, bytes };
}

function normalizeTarget(target: LearningUploadTarget): LearningUploadTarget {
  const classFields = {
    termId: target.termId.toLowerCase(), batchId: target.batchId.toLowerCase(), subjectId: target.subjectId.toLowerCase(),
  };
  return target.kind === 'submission'
    ? { kind: target.kind, ...classFields, assignmentId: target.assignmentId.toLowerCase() }
    : { kind: target.kind, ...classFields };
}

const notFound = () => new AppError(404, 'NOT_FOUND', 'The attachment was not found.');
const expired = () => new AppError(409, 'UPLOAD_EXPIRED', 'Upload the file again.');
const unavailable = () => new AppError(422, 'ATTACHMENT_UNAVAILABLE', 'Choose attachments uploaded for this resource.');

export function createLearningAttachments({ instituteId, Upload, storage }: {
  instituteId: Types.ObjectId;
  Upload: Model<UploadRecord>;
  storage?: S3Storage;
}) {
  function requireStorage() {
    if (!storage) throw new AppError(503, 'STORAGE_UNAVAILABLE', 'File storage is unavailable.');
    return storage;
  }

  function storageKeys(id: Types.ObjectId) {
    const suffix = `${instituteId.toHexString()}/learning/${id.toHexString()}`;
    return { stagingKey: `staging/${suffix}`, key: `attachments/${suffix}` };
  }

  return {
    async start({ uploaderId, input }: { uploaderId: string; input: LearningUploadCreate }): Promise<LearningUploadForm> {
      const objects = requireStorage();
      const { target, filename, contentType, bytes } = input;
      const _id = new Types.ObjectId();
      const now = Date.now();
      const form = await objects.createUpload({ key: storageKeys(_id).stagingKey, contentType, bytes, expiresIn: uploadGrantSeconds });
      await Upload.create({
        _id, instituteId, uploaderId, target: normalizeTarget(target), filename, contentType, bytes,
        expiresAt: new Date(now + unboundLifetimeMs),
      });
      return { uploadId: _id.toHexString(), ...form, expiresAt: new Date(now + uploadGrantSeconds * 1000).toISOString() };
    },

    async complete({ uploadId, uploaderId, authorize }: {
      uploadId: string; uploaderId: string; authorize(target: LearningUploadTarget): Promise<void>;
    }): Promise<LearningAttachment> {
      const filter = { _id: uploadId, instituteId, uploaderId };
      const upload = await Upload.findOne(filter).lean();
      if (!upload) throw notFound();
      await authorize(parse(learningUploadTargetSchema, upload.target));
      if (upload.expiresAt && upload.expiresAt <= new Date()) throw expired();
      if (upload.completedAt) return describeAttachment(upload);
      await requireStorage().promote({ ...storageKeys(upload._id), contentType: upload.contentType, bytes: upload.bytes });
      const completedAt = new Date();
      const updated = await Upload.findOneAndUpdate(
        { ...filter, expiresAt: { $gt: completedAt }, completedAt: { $exists: false } },
        { $set: { completedAt } }, { new: true },
      ).lean();
      if (updated) return describeAttachment(updated);
      const completed = await Upload.findOne({
        ...filter, completedAt: { $exists: true },
        $or: [{ resourceId: { $exists: true } }, { expiresAt: { $gt: completedAt } }],
      }).lean();
      if (!completed) throw expired();
      return describeAttachment(completed);
    },

    async replace({ uploaderId, target, resourceId, attachmentIds, session }: ReplaceInput): Promise<LearningAttachment[]> {
      const ids = attachmentIds.map((id) => id.toLowerCase());
      const normalized = normalizeTarget(target);
      const resource = { instituteId, 'target.kind': normalized.kind, resourceId };
      const eligible = { resourceId: { $exists: false }, uploaderId, expiresAt: { $gt: new Date() } };
      const selection = {
        _id: { $in: ids }, instituteId, 'target.kind': normalized.kind,
        'target.termId': normalized.termId, 'target.batchId': normalized.batchId, 'target.subjectId': normalized.subjectId,
        'target.assignmentId': normalized.kind === 'submission' ? normalized.assignmentId : { $exists: false },
        completedAt: { $exists: true },
      };
      const selected = ids.length ? await Upload.find({
        ...selection, $or: [{ resourceId }, eligible],
      }).session(session).lean() : [];
      if (selected.length !== ids.length) throw unavailable();

      const unattached = selected.filter((upload) => !upload.resourceId);
      if (unattached.length) {
        const result = await Upload.updateMany(
          { ...selection, ...eligible, _id: { $in: unattached.map((upload) => upload._id) } },
          { $set: { resourceId }, $unset: { expiresAt: 1 } }, { session },
        );
        if (result.matchedCount !== unattached.length) throw unavailable();
      }
      await Upload.updateMany(
        { ...resource, _id: { $nin: ids } },
        { $unset: { resourceId: 1 }, $set: { expiresAt: new Date() } }, { session },
      );
      const byId = new Map(selected.map((upload) => [upload._id.toHexString(), describeAttachment(upload)]));
      return ids.map((id) => byId.get(id)!);
    },

    async download({ kind, resourceId, attachmentId }: DownloadInput) {
      const upload = await Upload.findOne({
        _id: attachmentId, instituteId, 'target.kind': kind, resourceId, completedAt: { $exists: true },
      }).lean();
      if (!upload) throw notFound();
      return { url: await requireStorage().createDownload({
        key: storageKeys(upload._id).key, filename: upload.filename, expiresIn: downloadGrantSeconds,
      }) };
    },

    async sweep(now = new Date()) {
      if (!storage) return;
      // Allow in-flight promotions and download grants to settle before deleting bytes.
      const filter = { instituteId, resourceId: { $exists: false }, expiresAt: { $lte: new Date(now.getTime() - cleanupGraceMs) } };
      const uploads = await Upload.find(filter).sort({ expiresAt: 1 }).limit(20).select({ _id: 1 }).lean();
      const results = await Promise.allSettled(uploads.map(async ({ _id }) => {
        const { key, stagingKey } = storageKeys(_id);
        await Promise.all([storage.delete(key), storage.delete(stagingKey)]);
        await Upload.deleteOne({ ...filter, _id });
      }));
      if (results.some((result) => result.status === 'rejected')) throw new Error('Attachment cleanup did not finish');
    },
  } satisfies LearningAttachments & Record<string, unknown>;
}

type UploadService = ReturnType<typeof createLearningAttachments>;

export function createLearningUploadRouter(deps: SessionDependencies & {
  attachments: UploadService;
  authorizeUpload(res: Response, target: LearningUploadTarget): Promise<void>;
}) {
  const router = Router();
  router.use(createRequireAuth(deps));
  router.use(requireExpectedActor);
  router.post('/', async (req, res) => {
    const input = parse(learningUploadCreateSchema, req.body);
    await deps.authorizeUpload(res, input.target);
    const user = res.locals.user as AuthUser;
    res.status(201).json(await deps.attachments.start({ uploaderId: user.id, input }));
  });
  router.post('/:uploadId/complete', async (req, res) => {
    const uploadId = parse(objectIdSchema, req.params.uploadId);
    const user = res.locals.user as AuthUser;
    const attachment = await deps.attachments.complete({
      uploadId, uploaderId: user.id, authorize: (target) => deps.authorizeUpload(res, target),
    });
    res.json({ attachment });
  });
  return router;
}

export function createLearningUploadCleanup({ attachments, logger }: { attachments: UploadService; logger: Logger }) {
  let sweep: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (sweep) return;
    sweep = attachments.sweep().catch(() => logger.warn('Could not clean up learning attachments')).finally(() => {
      sweep = undefined;
    });
  }, 60_000).unref();
  return {
    async close() {
      clearInterval(timer);
      await sweep;
    },
  };
}
