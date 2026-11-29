import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Types } from 'mongoose';
import { todayInTimeZone } from '../src/academics/access.js';
import { createAcademicModels } from '../src/academics/models.js';
import { hashPassword } from '../src/auth/crypto.js';
import { seedDemoData } from '../src/cli/demo-data.js';
import { parseEnv } from '../src/env.js';
import { createAuthModels } from '../src/models/auth.js';
import { connectMongo, createRuntime } from '../src/runtime.js';

async function main() {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  try {
    const api = new URL(process.env.E2E_API_URL ?? 'http://localhost:4000');
    const student = new URL(process.env.E2E_STUDENT_URL ?? 'http://localhost:5173');
    const staff = new URL('/staff/', process.env.E2E_STAFF_URL ?? 'http://localhost:5174');
    const config = parseEnv({
      S3_BUCKET: process.env.S3_BUCKET,
      S3_REGION: process.env.S3_REGION,
      S3_ENDPOINT: process.env.S3_ENDPOINT,
      S3_PUBLIC_ENDPOINT: process.env.S3_PUBLIC_ENDPOINT,
      S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
      S3_ACCESS_KEY_ID: process.env.S3_ACCESS_KEY_ID,
      S3_SECRET_ACCESS_KEY: process.env.S3_SECRET_ACCESS_KEY,
      NODE_ENV: 'test',
      PORT: api.port,
      MONGODB_URI: replica.getUri(),
      REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
      TENANT_INSTITUTE_ID: new Types.ObjectId().toHexString(),
      JWT_SECRET: randomBytes(32).toString('hex'),
      COOKIE_SECURE: 'false',
      WEB_ORIGINS: [student.origin, staff.origin].join(','),
      STUDENT_WEB_URL: student.href,
      STAFF_WEB_URL: staff.href,
      // Printable invitations require a configured provider. No browser test signs in to Google.
      GOOGLE_OIDC_CLIENT_ID: 'browser-test-client',
      GOOGLE_OIDC_CLIENT_SECRET: 'browser-test-secret',
      GOOGLE_OIDC_REDIRECT_URI: new URL('/api/v1/identity/oidc/google/callback', student).href,
      LOG_LEVEL: 'warn',
    });
    const connection = await connectMongo(config.MONGODB_URI);
    try {
      const models = createAuthModels(connection);
      await models.initialize();
      await seedDemoData(models, config.TENANT_INSTITUTE_ID, 'test', config.INSTITUTE_TIME_ZONE);
      const academics = createAcademicModels(connection);
      const instituteId = config.TENANT_INSTITUTE_ID;
      await models.Institute.updateOne({ instituteId }, { $set: { 'settings.google.enabled': true } });
      await models.User.create({
        instituteId,
        role: 'student',
        username: 'e2e.other-student',
        displayName: 'Jamie Das',
        passwordHash: await hashPassword('InstioraSecondTest!23'),
        mustChangePassword: false,
      });
      const demo = await models.User.findOne({ instituteId, username: 'demo.student' }).orFail();
      const subject = await academics.Subject.findOne({ instituteId, code: 'DEMO-MA101' }).orFail();
      const enrollment = await academics.Enrollment.findOne({ instituteId, studentId: demo._id, subjectId: subject._id }).orFail();
      const priorYear = Number(todayInTimeZone(config.INSTITUTE_TIME_ZONE).slice(0, 4)) - 1;
      const term = await academics.Term.create({
        instituteId, name: 'Prior demo term', startsOn: `${priorYear}-01-01`, endsOn: `${priorYear}-12-31`,
      });
      await academics.Enrollment.create({
        instituteId, termId: term._id, studentId: demo._id, subjectId: subject._id, batchId: enrollment.batchId,
      });
    } finally {
      await connection.close();
    }
    // Browser tests share a proxy IP. The app integration tests exercise the default limit.
    const runtime = await createRuntime(config, { passwordLoginLimit: 200 });
    const server = runtime.app.listen(config.PORT, api.hostname);
    try {
      await once(server, 'listening');
    } catch (error) {
      await runtime.close();
      throw error;
    }
    async function stop() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await runtime.close();
      await replica.stop();
    }
    process.once('SIGTERM', () => { void stop(); });
    process.once('SIGINT', () => { void stop(); });
  } catch (error) {
    await replica.stop();
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
