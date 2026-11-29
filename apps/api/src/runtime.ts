import mongoose from 'mongoose';
import { Redis } from 'ioredis';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import { Router } from 'express';
import { createApp } from './app.js';
import { createAcademicModels } from './academics/models.js';
import { createAcademicRouter } from './academics/router.js';
import { createAuditRouter } from './audit/router.js';
import { createAuthRouter } from './auth/router.js';
import { createTransportModels } from './campus-transport/models.js';
import { createGalleryUploadCleanup } from './campus/gallery/objects.js';
import { createLibraryModels } from './campus/library/models.js';
import { createCampusModels } from './campus/models.js';
import { createQrAttendanceModels } from './campus/qr/models.js';
import { createCampusRouter } from './campus/router.js';
import { createCommunicationModels } from './communication/models.js';
import { createCommunicationRouter } from './communication/router.js';
import { createDashboardCache } from './dashboards/cache.js';
import type { ApiConfig } from './env.js';
import { listDueFeeInstallments } from './fees/due-installments.js';
import { createFeeModels } from './fees/models.js';
import { createFeesRouter } from './fees/router.js';
import { createIdentityInviteDelivery } from './identity/invite-delivery.js';
import { getIdentityInviteModel } from './identity/invite.js';
import { createIdentityMethodsRouter } from './identity/methods.js';
import { createOidcProviders } from './identity/oidc-provider.js';
import { createOidcRouter } from './identity/oidc-router.js';
import { createOidcStateModel } from './identity/oidc-state.js';
import { createIdentityProvisioningRouter } from './identity/provisioning-router.js';
import { createAuthorizeLearningUpload } from './learning/access.js';
import { createLearningModels } from './learning/models.js';
import { createLearningRouter } from './learning/router.js';
import { createLearningAttachments, createLearningUploadCleanup, createLearningUploadRouter, getLearningUploadModel } from './learning/uploads.js';
import { createAuthModels } from './models/auth.js';
import { createNotificationModels } from './notifications/models.js';
import { createNotificationRouter } from './notifications/router.js';
import { enqueueCampusPublicationNotification } from './notifications/service.js';
import { createNotificationWorker } from './notifications/worker.js';
import { configureErrorReporting, createLogger } from './observability.js';
import { createPasswordResetMail } from './password-reset-mail.js';
import { createS3Storage } from './storage/s3.js';
import { createSupportModels } from './support/models.js';
import { createSupportRouter } from './support/router.js';

export async function connectMongo(uri: string) {
  const connection = mongoose.createConnection(uri, { serverSelectionTimeoutMS: 10_000 });
  try {
    await connection.asPromise();
    const server = await connection.db?.admin().command({ hello: 1 });
    if (!server?.setName && server?.msg !== 'isdbgrid') {
      throw new Error('MongoDB must support transactions. Configure a replica set or a sharded cluster.');
    }
    return connection;
  } catch (error) {
    await connection.close().catch(() => {});
    throw error;
  }
}

export async function createRuntime(config: ApiConfig, testOptions?: { passwordLoginLimit: number }) {
  const logger = createLogger(config);
  const errors = configureErrorReporting(config);
  const connection = await connectMongo(config.MONGODB_URI);
  const redis = new Redis(config.REDIS_URL, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
    commandTimeout: 2_000,
    enableOfflineQueue: false,
  });
  redis.on('error', () => logger.warn('Redis connection error'));
  connection.on('error', () => logger.warn('MongoDB connection error'));

  try {
    await redis.connect();
    const models = createAuthModels(connection);
    const academics = createAcademicModels(connection);
    const fees = createFeeModels(connection);
    const communication = createCommunicationModels(connection);
    const notifications = createNotificationModels(connection);
    const learning = createLearningModels(connection);
    const support = createSupportModels(connection);
    const campus = createCampusModels(connection);
    const transport = createTransportModels(connection);
    const library = createLibraryModels(connection);
    const qr = createQrAttendanceModels(connection);
    const Upload = getLearningUploadModel(connection);
    const invites = getIdentityInviteModel(connection);
    const states = createOidcStateModel(connection);
    await Promise.all([
      models.initialize(), academics.initialize(), fees.initialize(),
      communication.initialize(), notifications.initialize(), invites.init(), states.init(),
      learning.initialize(), support.initialize(), Upload.init(),
      campus.initialize(), transport.initialize(), library.initialize(), qr.initialize(),
    ]);
    const session = { models, instituteId: config.TENANT_INSTITUTE_ID, jwtSecret: config.JWT_SECRET };
    const academic = { ...session, academics, notifications, timeZone: config.INSTITUTE_TIME_ZONE };
    const feesDeps = { ...academic, fees };

    const mail = createPasswordResetMail(config, redis, logger);
    const storage = config.s3 ? createS3Storage(config.s3) : undefined;
    const attachments = createLearningAttachments({ instituteId: session.instituteId, Upload, storage });
    try {
      const auth = await createAuthRouter({
        ...session,
        secureCookies: config.COOKIE_SECURE,
        sendPasswordReset: mail.send,
        onPasswordResetSendError: () => logger.warn('Could not queue password reset email'),
      });
      const configuredProviders = new Set(Object.keys(config.oidc) as Array<keyof ApiConfig['oidc']>);
      const identity = Router();
      identity.use(createOidcRouter({
        ...session, states, invites, providers: createOidcProviders(config.oidc), secureCookies: config.COOKIE_SECURE,
        studentWebUrl: config.STUDENT_WEB_URL, staffWebUrl: config.STAFF_WEB_URL,
      }));
      identity.use(await createIdentityMethodsRouter({ ...session, configuredProviders }));
      identity.use('/admin', createIdentityProvisioningRouter({
        ...academic, invites, configuredProviders,
        studentUrl: config.STUDENT_WEB_URL.href, staffUrl: config.STAFF_WEB_URL.href,
        delivery: createIdentityInviteDelivery(config),
      }));
      const learningApi = Router();
      const learningDeps = { ...academic, learning, attachments };
      learningApi.use('/uploads', createLearningUploadRouter({
        ...session, attachments, authorizeUpload: createAuthorizeLearningUpload(learningDeps),
      }));
      learningApi.use(createLearningRouter(learningDeps));
      const app = createApp({
        config, auth, identity, logger,
        audit: createAuditRouter(session),
        passwordLoginLimit: config.NODE_ENV === 'test' ? testOptions?.passwordLoginLimit : undefined,
        academics: createAcademicRouter(academic, createDashboardCache(redis, (operation) => {
          logger.warn({ operation }, 'Dashboard attendance cache unavailable');
        })),
        fees: createFeesRouter(feesDeps),
        communication: createCommunicationRouter({
          ...academic, communication,
          notifyPublication: (payload, dbSession) => enqueueCampusPublicationNotification({ notifications }, payload, dbSession),
        }),
        notifications: createNotificationRouter({ ...session, notifications, vapidPublicKey: config.VAPID_PUBLIC_KEY }),
        learning: learningApi,
        support: createSupportRouter({ ...academic, support }),
        campus: createCampusRouter({ ...academic, campus, transport, library, qr, storage }),
        checkReadiness: async () => {
          if (connection.readyState !== 1 || redis.status !== 'ready' || !connection.db) return false;
          const [mongo, redisResponse] = await Promise.all([
            connection.db.command({ ping: 1 }, { timeoutMS: 1_500 }),
            redis.ping(),
          ]);
          return mongo.ok === 1 && redisResponse === 'PONG';
        },
        createRateLimitStore: (kind) => new RedisStore({
          prefix: 'instiora:ratelimit:' + config.TENANT_INSTITUTE_ID.toHexString() + ':' + kind + ':',
          sendCommand: (command: string, ...args: string[]) => redis.call(command, ...args) as Promise<RedisReply>,
        }),
        captureError: errors.capture,
        async auditRejectedLogin(requestId, event) {
          await models.AuditLog.create({ instituteId: config.TENANT_INSTITUTE_ID, event, requestId });
        },
      });
      const notificationWorker = createNotificationWorker({
        ...session, notifications, config, logger,
        feeReminderSource: (query) => listDueFeeInstallments(feesDeps, query),
      });
      const uploadCleanup = storage && createLearningUploadCleanup({ attachments, logger });
      const galleryCleanup = storage && createGalleryUploadCleanup({ instituteId: session.instituteId, campus, storage, logger });

      return {
        app, logger,
        async close() {
          await Promise.allSettled([mail.close(), notificationWorker.close(), uploadCleanup?.close(), galleryCleanup?.close()]);
          storage?.close();
          redis.disconnect();
          await Promise.allSettled([connection.close(), errors.close()]);
        },
      };
    } catch (error) {
      await mail.close();
      storage?.close();
      throw error;
    }
  } catch (error) {
    redis.disconnect();
    await Promise.allSettled([connection.close(), errors.close()]);
    throw error;
  }
}
