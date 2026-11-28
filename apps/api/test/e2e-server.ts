import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Types } from 'mongoose';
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
      LOG_LEVEL: 'warn',
    });
    const connection = await connectMongo(config.MONGODB_URI);
    try {
      const models = createAuthModels(connection);
      await models.initialize();
      await seedDemoData(models, config.TENANT_INSTITUTE_ID, 'test');
    } finally {
      await connection.close();
    }
    const runtime = await createRuntime(config);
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
