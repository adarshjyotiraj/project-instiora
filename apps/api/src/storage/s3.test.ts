import { CreateBucketCommand, DeleteObjectsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createS3Storage, type S3Storage } from './s3.js';

const endpoint = process.env.TEST_S3_ENDPOINT;
const credentials = { accessKeyId: 'instiora-local', secretAccessKey: 'instiora-local-test-secret' };
const clientConfig = { endpoint, region: 'us-east-1', credentials, forcePathStyle: true };
const bucket = `instiora-test-${randomUUID()}`;

describe.skipIf(!endpoint)('learning object storage against an S3-compatible server', () => {
  let client: S3Client;
  let storage: S3Storage;

  beforeAll(async () => {
    client = new S3Client(clientConfig);
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
    storage = createS3Storage({ ...clientConfig, bucket });
  });

  afterAll(async () => {
    if (!client) return;
    const { Contents = [] } = await client.send(new ListObjectsV2Command({ Bucket: bucket }));
    if (Contents.length) await client.send(new DeleteObjectsCommand({
      Bucket: bucket, Delete: { Objects: Contents.map(({ Key }) => ({ Key })) },
    }));
    const { DeleteBucketCommand } = await import('@aws-sdk/client-s3');
    await client.send(new DeleteBucketCommand({ Bucket: bucket }));
    client.destroy();
    storage?.close();
  });

  async function post(form: { url: string; fields: Record<string, string> }, content: string) {
    const body = new FormData();
    for (const [name, value] of Object.entries(form.fields)) body.append(name, value);
    body.append('file', new Blob([content], { type: 'text/plain' }), 'notes.txt');
    return fetch(form.url, { method: 'POST', body });
  }

  it('uses a private, size-constrained staging form and keeps the first verified bytes on replay', async () => {
    const stagingKey = 'staging/institute/upload';
    const key = 'learning/institute/upload';
    const contentType = 'text/plain';
    const form = await storage.createUpload({ key: stagingKey, contentType, bytes: 5, expiresIn: 60 });
    expect((await post(form, 'oversized')).ok).toBe(false);
    expect((await post(form, 'first')).ok).toBe(true);
    await Promise.all([1, 2].map(() => storage.promote({ stagingKey, key, contentType, bytes: 5 })));
    expect((await post(form, 'other')).ok).toBe(true);
    await storage.promote({ stagingKey, key, contentType, bytes: 5 });

    expect((await fetch(`${endpoint}/${bucket}/${key}`)).ok).toBe(false);
    const url = await storage.createDownload({ key, filename: 'Lecture १.txt', expiresIn: 60 });
    const reply = await fetch(url);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('content-disposition')).toContain("filename*=UTF-8''Lecture%20%E0%A5%A7.txt");
    expect(reply.headers.get('content-type')).toBe('application/octet-stream');
    expect(await reply.text()).toBe('first');
  });
});
