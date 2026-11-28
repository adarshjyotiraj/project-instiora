import {
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';
import { AppError } from '../errors.js';

export interface S3StorageConfig {
  bucket: string;
  region: string;
  endpoint?: string;
  publicEndpoint?: string;
  forcePathStyle: boolean;
  credentials?: { accessKeyId: string; secretAccessKey: string };
}

interface ObjectDetails { key: string; contentType: string; bytes: number }

export interface S3Storage {
  createUpload(input: ObjectDetails & { expiresIn: number }): Promise<{ url: string; fields: Record<string, string> }>;
  promote(input: ObjectDetails & { stagingKey: string }): Promise<void>;
  createDownload(input: { key: string; filename: string; expiresIn: number }): Promise<string>;
  delete(key: string): Promise<void>;
  close(): void;
}

function statusOf(error: unknown): number | undefined {
  if (error && typeof error === 'object' && '$metadata' in error) {
    return (error.$metadata as { httpStatusCode?: number } | undefined)?.httpStatusCode;
  }
}

function attachmentDisposition(filename: string) {
  const fallback = filename.replace(/[^a-z0-9_. -]/gi, '_');
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (character) =>
    '%' + character.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export function createS3Storage({ bucket, endpoint, publicEndpoint, ...options }: S3StorageConfig): S3Storage {
  const settings = {
    ...options,
    requestChecksumCalculation: 'WHEN_REQUIRED' as const,
    responseChecksumValidation: 'WHEN_REQUIRED' as const,
  };
  const client = new S3Client({ ...settings, endpoint });
  const signer = publicEndpoint ? new S3Client({ ...settings, endpoint: publicEndpoint }) : client;

  async function alreadyPromoted(key: string, contentType: string, bytes: number, abortSignal: AbortSignal) {
    const object = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal })
      .catch((error: unknown) => {
        if (statusOf(error) === 404) return null;
        throw error;
      });
    if (!object) return false;
    if (object.ContentLength !== bytes || object.ContentType !== contentType) {
      throw new Error('Stored object does not match its finalized metadata');
    }
    return true;
  }

  return {
    createUpload({ key, contentType, bytes, expiresIn }) {
      return createPresignedPost(signer, {
        Bucket: bucket, Key: key, Expires: expiresIn,
        Fields: { 'Content-Type': contentType },
        Conditions: [['content-length-range', bytes, bytes]],
      });
    },

    async promote({ stagingKey, key, contentType, bytes }) {
      const abortSignal = AbortSignal.timeout(60_000);
      if (await alreadyPromoted(key, contentType, bytes, abortSignal)) return;
      const source = await client.send(new GetObjectCommand({ Bucket: bucket, Key: stagingKey }), { abortSignal })
        .catch((error: unknown) => {
          if (statusOf(error) === 404) {
            throw new AppError(409, 'UPLOAD_MISSING', 'Upload the file before completing it.');
          }
          throw error;
        });
      const body = source.Body;
      if (!(body instanceof Readable)) throw new Error('Object storage did not return a readable stream');
      try {
        if (source.ContentLength !== bytes || source.ContentType !== contentType) {
          throw new AppError(422, 'UPLOAD_MISMATCH', 'The uploaded file does not match its declared size or type.');
        }
        // Make concurrent completions and presigned POST replay safe at the final key.
        await client.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: body, ContentLength: bytes, ContentType: contentType, IfNoneMatch: '*',
        }), { abortSignal });
      } catch (error) {
        const status = statusOf(error);
        if ((status === 412 || status === 409) && await alreadyPromoted(key, contentType, bytes, abortSignal)) return;
        throw error;
      } finally {
        body.destroy();
      }
    },

    createDownload({ key, filename, expiresIn }) {
      return getSignedUrl(signer, new GetObjectCommand({
        Bucket: bucket, Key: key, ResponseContentDisposition: attachmentDisposition(filename),
        ResponseContentType: 'application/octet-stream', ResponseCacheControl: 'private, no-store',
      }), { expiresIn });
    },

    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(15_000) });
    },

    close() {
      if (signer !== client) signer.destroy();
      client.destroy();
    },
  };
}
