import type { Role } from '@instiora/shared';
import type { Types } from 'mongoose';
import { createAcademicModels } from '../academics/models.js';
import { hashPassword } from '../auth/crypto.js';
import { seedDemoAcademics } from './demo-academics.js';
import type { AuthModels } from '../models/auth.js';
import { ensureInstitute } from './bootstrap.js';

const demoUsers: {
  username: string;
  displayName: string;
  email?: string;
  role: Role;
  password: string;
  mustChangePassword: boolean;
}[] = [
  {
    username: 'demo.student', displayName: 'Avery Rao', email: 'student@instiora.test', role: 'student',
    password: 'InstioraStudentTest!23', mustChangePassword: false,
  },
  {
    username: 'demo.admin', displayName: 'Samir Patel', email: 'admin@instiora.test', role: 'admin',
    password: 'InstioraAdminTest!23', mustChangePassword: false,
  },
  {
    username: 'demo.teacher', displayName: 'Anika Mehta', email: 'teacher@instiora.test', role: 'teacher',
    password: 'InstioraTeacherTest!23', mustChangePassword: false,
  },
  {
    username: 'demo.first', displayName: 'Maya Singh', role: 'student',
    password: 'InstioraFirstTest!23', mustChangePassword: true,
  },
];

export class SeedDisabledError extends Error {}

export function assertSeedAllowed(environment: string | undefined) {
  if (environment === 'production') throw new SeedDisabledError('Seeding is disabled in production.');
}

export async function seedDemoData(models: AuthModels, instituteId: Types.ObjectId, environment: string, timeZone = "Asia/Kolkata") {
  assertSeedAllowed(environment);
  await ensureInstitute(models, instituteId, 'Instiora College');
  for (const { password, ...account } of demoUsers) {
    if (await models.User.exists({ instituteId, username: account.username })) continue;
    await models.User.updateOne(
      { instituteId, username: account.username },
      { $setOnInsert: { ...account, passwordHash: await hashPassword(password) } },
      { upsert: true, timestamps: false, runValidators: true },
    );
  }
  const academics = createAcademicModels(models.connection);
  await academics.initialize();
  await seedDemoAcademics(models, academics, instituteId, timeZone);
}
