import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Types, type Connection } from 'mongoose';
import { verifyPassword } from '../auth/crypto.js';
import { createAuthModels, type AuthModels } from '../models/auth.js';
import { connectMongo } from '../runtime.js';
import { bootstrapFirstAdmin } from './bootstrap.js';
import { seedDemoData } from './demo-data.js';

const instituteId = new Types.ObjectId();
let replica: MongoMemoryReplSet;
let connection: Connection;
let models: AuthModels;

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  connection = await connectMongo(replica.getUri());
  models = createAuthModels(connection);
  await models.initialize();
});

afterAll(async () => {
  await connection?.close();
  await replica?.stop();
});

describe('admin and seed CLI', () => {
  it('creates at most one first admin across concurrent invocations and hashes the password', async () => {
    const profile = {
      instituteId, instituteName: 'Phase 0 College', displayName: 'Initial Admin',
      username: 'admin.initial', password: 'TemporaryPassword!24',
    };
    const results = await Promise.allSettled([
      bootstrapFirstAdmin(models, profile),
      bootstrapFirstAdmin(models, { ...profile, username: 'admin.second' }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const admins = await models.User.find({ instituteId, role: 'admin' }).select('+passwordHash').lean();
    expect(admins).toHaveLength(1);
    expect(admins[0]?.mustChangePassword).toBe(true);
    const hash = admins[0]?.passwordHash;
    expect(hash).toBeDefined();
    expect(await verifyPassword(hash!, profile.password)).toBe(true);
  });

  it('refuses the production seed command before connecting to the database', async () => {
    const run = promisify(execFile);
    await expect(run(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./seed.ts', import.meta.url))], {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      env: { ...process.env, NODE_ENV: 'production' },
    })).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('Seeding is disabled in production.') });
  });

  it('does not reset a seeded account on rerun', async () => {
    const seedInstitute = new Types.ObjectId();
    await seedDemoData(models, seedInstitute, 'test');
    await models.User.updateOne({ instituteId: seedInstitute, username: 'demo.student' }, { displayName: 'Edited Student' });
    await seedDemoData(models, seedInstitute, 'test');
    expect(await models.User.countDocuments({ instituteId: seedInstitute })).toBe(4);
    expect(await models.User.findOne({ instituteId: seedInstitute, username: 'demo.student' }).lean())
      .toMatchObject({ displayName: 'Edited Student' });
  });
});
