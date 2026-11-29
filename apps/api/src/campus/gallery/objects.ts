import type { GalleryImageType } from '@instiora/shared';
import type { Types } from 'mongoose';
import type { Logger } from 'pino';
import { AppError } from '../../errors.js';
import type { S3Storage } from '../../storage/s3.js';
import type { CampusModels } from '../models.js';

export const galleryUploadGrantSeconds = 600;
export const galleryDownloadGrantSeconds = 60;
export const galleryPendingLifetimeMs = 24 * 60 * 60 * 1000;
const cleanupGraceMs = 5 * 60 * 1000;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function galleryStorageKeys(instituteId: Types.ObjectId, photoId: Types.ObjectId) {
  const suffix = `${instituteId.toHexString()}/gallery/${photoId.toHexString()}`;
  return { stagingKey: `staging/${suffix}`, key: `photos/${suffix}` };
}

export function galleryImagePrefix(contentType: GalleryImageType, bytes: number) {
  return { bytes: 24, validate(prefix: Buffer) {
    const valid = (() => {
      switch (contentType) {
        case 'image/jpeg':
          return bytes >= 10 && prefix.length >= 4 && prefix[0] === 255 && prefix[1] === 216 &&
            prefix[2] === 255 && prefix[3]! > 0 && prefix[3] !== 216 && prefix[3] !== 217;
        case 'image/png':
          return prefix.length >= 24 && prefix.subarray(0, 8).equals(pngSignature) && prefix.readUInt32BE(8) === 13 &&
            prefix.toString('ascii', 12, 16) === 'IHDR' && prefix.readUInt32BE(16) > 0 && prefix.readUInt32BE(20) > 0;
        case 'image/webp': {
          if (prefix.length < 20 || prefix.toString('ascii', 0, 4) !== 'RIFF' || prefix.readUInt32LE(4) + 8 !== bytes ||
              prefix.toString('ascii', 8, 12) !== 'WEBP') return false;
          const length = prefix.readUInt32LE(16);
          return length > 0 && length <= bytes - 20 && ['VP8 ', 'VP8L', 'VP8X'].includes(prefix.toString('ascii', 12, 16));
        }
      }
    })();
    if (!valid) throw new AppError(422, 'INVALID_GALLERY_IMAGE', 'Upload a JPEG, PNG, or WebP image matching the selected file type.');
  } };
}

export function createGalleryUploadCleanup({ instituteId, campus, storage, logger }: {
  instituteId: Types.ObjectId; campus: CampusModels; storage: S3Storage; logger: Logger;
}) {
  let sweep: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (sweep) return;
    sweep = (async () => {
      const filter = { instituteId, expiresAt: { $lte: new Date(Date.now() - cleanupGraceMs) } };
      const rows = await campus.GalleryPhoto.find(filter).sort({ expiresAt: 1 }).limit(20).select('_id').lean();
      const results = await Promise.allSettled(rows.map(async ({ _id }) => {
        const { key, stagingKey } = galleryStorageKeys(instituteId, _id);
        await Promise.all([storage.delete(key), storage.delete(stagingKey)]);
        await campus.GalleryPhoto.deleteOne({ ...filter, _id });
      }));
      if (results.some(({ status }) => status === 'rejected')) logger.warn('Could not clean up gallery photos');
    })().catch(() => logger.warn('Could not clean up gallery photos')).finally(() => { sweep = undefined; });
  }, 60_000).unref();
  return { async close() { clearInterval(timer); await sweep; } };
}
