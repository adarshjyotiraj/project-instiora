import {
  galleryAlbumSchema, galleryAlbumUpdateSchema, galleryUploadSchema, paginationSchema,
  type AuthUser, type GalleryAlbum, type GalleryPhoto, type GalleryUploadForm,
} from '@instiora/shared';
import { Router } from 'express';
import { Types } from 'mongoose';
import { pageOffset, parse, recordId, requireRecord, requireRole } from '../../academics/access.js';
import { writeAudit, type SessionDependencies } from '../../auth/context.js';
import { AppError } from '../../errors.js';
import type { S3Storage } from '../../storage/s3.js';
import type { CampusGate } from '../access.js';
import type { AlbumRecord, CampusModels, PhotoRecord } from '../models.js';
import { galleryDownloadGrantSeconds, galleryImagePrefix, galleryPendingLifetimeMs, galleryStorageKeys, galleryUploadGrantSeconds } from './objects.js';

interface GalleryDependencies extends SessionDependencies { campus: CampusModels; gate: CampusGate; storage?: S3Storage }

function albumView({ _id, title, description, published, revision }: AlbumRecord): GalleryAlbum {
  return { id: _id.toHexString(), title, description, published, revision };
}

function photoView({ _id, alt }: PhotoRecord): GalleryPhoto { return { id: _id.toHexString(), alt }; }

const expired = () => new AppError(409, 'UPLOAD_EXPIRED', 'The upload expired. Choose the image again.');
const active = { completedAt: { $exists: true }, expiresAt: null };

export function createGalleryRouter(deps: GalleryDependencies) {
  const { instituteId, campus: { GalleryAlbum, GalleryPhoto }, gate, storage } = deps;
  const router = Router();
  const transaction = GalleryAlbum.db.transaction.bind(GalleryAlbum.db);
  const albumScope = (actor: AuthUser) => ({ instituteId, ...(actor.role === 'admin' ? {} : { published: true }) });
  function requireStorage() {
    if (!storage) throw new AppError(503, 'STORAGE_UNAVAILABLE', 'Photo storage is unavailable.');
    return storage;
  }

  router.use(async (_req, res, next) => {
    await gate(res.locals.user as AuthUser, 'gallery');
    next();
  });

  router.get('/albums', async (req, res) => {
    const actor = res.locals.user as AuthUser;
    const query = parse(paginationSchema, req.query);
    const filter = albumScope(actor);
    const [rows, total] = await Promise.all([
      GalleryAlbum.find(filter).sort({ _id: -1 }).skip(pageOffset(query)).limit(query.limit).lean(),
      GalleryAlbum.countDocuments(filter),
    ]);
    res.json({ page: query.page, limit: query.limit, total, items: rows.map(albumView) });
  });

  router.post('/albums', async (req, res) => {
    const admin = requireRole(res, 'admin');
    const body = parse(galleryAlbumSchema, req.body);
    const album = await transaction(async (session) => {
      const album = new GalleryAlbum({ instituteId, ...body });
      await album.save({ session });
      await writeAudit(deps, res, 'gallery_album_created', recordId(admin.id), session, { entityId: album._id });
      return album;
    });
    res.status(201).json(albumView(album));
  });

  router.patch('/albums/:albumId', async (req, res) => {
    const admin = requireRole(res, 'admin');
    const id = recordId(req.params.albumId);
    const { revision, ...body } = parse(galleryAlbumUpdateSchema, req.body);
    const album = await transaction(async (session) => {
      const filter = { instituteId, _id: id };
      const current = requireRecord(await GalleryAlbum.findOne(filter).session(session).lean(), 'Album');
      if (current.revision !== revision) throw new AppError(409, 'CONFLICT', 'The album changed. Refresh it and try again.');
      const updated = requireRecord(await GalleryAlbum.findOneAndUpdate(filter, {
        $set: body, $inc: { revision: 1 },
      }, { new: true, runValidators: true, session }).lean(), 'Album');
      await writeAudit(deps, res, 'gallery_album_updated', recordId(admin.id), session, { entityId: id });
      return updated;
    });
    res.json(albumView(album));
  });

  router.get('/albums/:albumId/photos', async (req, res) => {
    const actor = res.locals.user as AuthUser;
    const albumId = recordId(req.params.albumId);
    const query = parse(paginationSchema, req.query);
    requireRecord(await GalleryAlbum.exists({ ...albumScope(actor), _id: albumId }), 'Album');
    const filter = { instituteId, albumId, ...active };
    const [rows, total] = await Promise.all([
      GalleryPhoto.find(filter).sort({ _id: 1 }).skip(pageOffset(query)).limit(query.limit).lean(),
      GalleryPhoto.countDocuments(filter),
    ]);
    res.json({ page: query.page, limit: query.limit, total, items: rows.map(photoView) });
  });

  router.post('/albums/:albumId/photos', async (req, res) => {
    const admin = requireRole(res, 'admin');
    const albumId = recordId(req.params.albumId);
    const body = parse(galleryUploadSchema, req.body);
    requireRecord(await GalleryAlbum.exists({ instituteId, _id: albumId }), 'Album');
    const id = new Types.ObjectId();
    const { stagingKey } = galleryStorageKeys(instituteId, id);
    const form = await requireStorage().createUpload({
      key: stagingKey, contentType: body.contentType, bytes: body.bytes, expiresIn: galleryUploadGrantSeconds,
    });
    await GalleryPhoto.create({
      _id: id, instituteId, albumId, uploaderId: recordId(admin.id), ...body,
      expiresAt: new Date(Date.now() + galleryPendingLifetimeMs),
    });
    res.status(201).json({ uploadId: id.toHexString(), ...form } satisfies GalleryUploadForm);
  });

  router.post('/albums/:albumId/photos/:photoId/complete', async (req, res) => {
    const admin = requireRole(res, 'admin');
    const albumId = recordId(req.params.albumId);
    const photoId = recordId(req.params.photoId);
    const uploaderId = recordId(admin.id);
    requireRecord(await GalleryAlbum.exists({ instituteId, _id: albumId }), 'Album');
    const filter = { instituteId, albumId, _id: photoId, uploaderId };
    const photo = requireRecord(await GalleryPhoto.findOne(filter).lean(), 'Photo');
    if (photo.completedAt && !photo.expiresAt) { res.json(photoView(photo)); return; }
    if (photo.completedAt || !photo.expiresAt || photo.expiresAt <= new Date()) throw expired();
    const { contentType, bytes } = photo;
    await requireStorage().promote({
      ...galleryStorageKeys(instituteId, photoId), contentType, bytes, prefix: galleryImagePrefix(contentType, bytes),
    });
    const completedAt = new Date();
    const completed = await transaction(async (session) => {
      const updated = await GalleryPhoto.findOneAndUpdate({
        ...filter, expiresAt: { $gt: completedAt }, completedAt: { $exists: false },
      }, { $set: { completedAt }, $unset: { expiresAt: 1 } }, { session, new: true }).lean();
      if (updated) {
        await writeAudit(deps, res, 'gallery_photo_added', uploaderId, session, { entityId: photoId });
        return updated;
      }
      const previous = await GalleryPhoto.findOne({ ...filter, ...active }).session(session).lean();
      if (!previous) throw expired();
      return previous;
    });
    res.json(photoView(completed));
  });

  router.get('/albums/:albumId/photos/:photoId/image', async (req, res) => {
    const actor = res.locals.user as AuthUser;
    const albumId = recordId(req.params.albumId);
    const photoId = recordId(req.params.photoId);
    requireRecord(await GalleryAlbum.exists({ ...albumScope(actor), _id: albumId }), 'Album');
    const photo = requireRecord(await GalleryPhoto.findOne({ instituteId, albumId, _id: photoId, ...active }).lean(), 'Photo');
    const { key } = galleryStorageKeys(instituteId, photoId);
    res.json({ url: await requireStorage().createDownload({ key, imageType: photo.contentType, expiresIn: galleryDownloadGrantSeconds }) });
  });

  router.delete('/albums/:albumId/photos/:photoId', async (req, res) => {
    const admin = requireRole(res, 'admin');
    const albumId = recordId(req.params.albumId);
    const photoId = recordId(req.params.photoId);
    await transaction(async (session) => {
      const filter = { instituteId, albumId, _id: photoId, completedAt: active.completedAt };
      const photo = requireRecord(await GalleryPhoto.findOne(filter).session(session).lean(), 'Photo');
      if (!photo.expiresAt) {
        await GalleryPhoto.updateOne(filter, { $set: { expiresAt: new Date() } }, { session });
        await writeAudit(deps, res, 'gallery_photo_removed', recordId(admin.id), session, { entityId: photoId });
      }
    });
    res.sendStatus(204);
  });

  return router;
}
