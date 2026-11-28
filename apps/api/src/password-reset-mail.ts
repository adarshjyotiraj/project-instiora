import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { Role } from '@instiora/shared';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import nodemailer from 'nodemailer';
import type { Logger } from 'pino';
import type { ApiConfig } from './env.js';

type ResetMessage = { email: string; token: string; role: Role; expiresAt: number };
type EncryptedReset = { iv: string; tag: string; ciphertext: string };

export function createPasswordResetMail(config: ApiConfig, redis: Redis, logger: Logger) {
  if (!config.SMTP_URL || !config.SMTP_FROM) {
    return {
      async send(): Promise<never> { throw new Error('Password reset mail is unavailable'); },
      async close() {},
    };
  }

  const from = config.SMTP_FROM;
  const smtp = new URL(config.SMTP_URL);
  const secure = smtp.protocol === 'smtps:';
  const transport = nodemailer.createTransport({
    host: smtp.hostname,
    port: smtp.port ? Number(smtp.port) : secure ? 465 : 587,
    secure,
    auth: smtp.username ? { user: decodeURIComponent(smtp.username), pass: decodeURIComponent(smtp.password) } : undefined,
    connectionTimeout: 5_000,
    greetingTimeout: 5_000,
    socketTimeout: 10_000,
    requireTLS: config.NODE_ENV === 'production' && !secure,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const queueName = 'password-reset-' + config.TENANT_INSTITUTE_ID.toHexString();
  const key = Buffer.from(hkdfSync(
    'sha256', Buffer.from(config.JWT_SECRET, 'hex'), config.TENANT_INSTITUTE_ID.toHexString(), 'instiora/reset-mail/v1', 32,
  ));
  const prefix = 'instiora:jobs';
  const queue = new Queue<EncryptedReset>(queueName, {
    connection: redis,
    prefix,
    defaultJobOptions: {
      attempts: 4,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: true,
      removeOnFail: { age: 3600, count: 500 },
    },
  });
  const workerRedis = redis.duplicate({ maxRetriesPerRequest: null, commandTimeout: undefined });
  const worker = new Worker<EncryptedReset>(queueName, async (job) => {
    const message = decrypt(job.data);
    if (Date.now() >= message.expiresAt) return;
    const url = new URL(
      'reset-password', message.role === 'student' ? config.STUDENT_WEB_URL : config.STAFF_WEB_URL,
    );
    url.hash = new URLSearchParams({ token: message.token }).toString();
    try {
      await transport.sendMail({
        from,
        to: message.email,
        subject: 'Reset your Instiora password',
        text: 'Open this link to reset your Instiora password:\n\n' + url.href +
          '\n\nThe link expires in 30 minutes. If you did not request this, you can ignore this email.',
      });
    } catch {
      throw new Error('SMTP delivery failed');
    }
  }, { connection: workerRedis, prefix });

  queue.on('error', () => logger.warn('Password reset mail queue error'));
  worker.on('error', () => logger.warn('Password reset mail worker error'));
  worker.on('failed', (job) => {
    logger.warn({ jobId: job?.id, attemptsMade: job?.attemptsMade }, 'Password reset email attempt failed');
  });

  function encrypt(message: ResetMessage): EncryptedReset {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(message), 'utf8'), cipher.final()]);
    return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') };
  }

  function decrypt(message: EncryptedReset): ResetMessage {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(message.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(message.tag, 'base64'));
    const cleartext = Buffer.concat([decipher.update(Buffer.from(message.ciphertext, 'base64')), decipher.final()]);
    return JSON.parse(cleartext.toString('utf8')) as ResetMessage;
  }

  return {
    async send(message: Omit<ResetMessage, 'expiresAt'> & { expiresAt: Date }) {
      await queue.add('deliver', encrypt({ ...message, expiresAt: message.expiresAt.getTime() }));
    },
    async close() {
      await Promise.allSettled([worker.close(), queue.close()]);
      workerRedis.disconnect();
      transport.close();
    },
  };
}
