import { newPasswordSchema, normalizedEmailSchema, usernameSchema } from '@instiora/shared';
import { Types } from 'mongoose';
import { z } from 'zod';
import { hashPassword } from '../auth/crypto.js';
import type { AuthModels } from '../models/auth.js';

const inputSchema = z.object({
  instituteName: z.string().trim().min(1).max(160),
  displayName: z.string().trim().min(1).max(160),
  username: usernameSchema,
  email: normalizedEmailSchema.optional(),
  password: newPasswordSchema,
});

export async function ensureInstitute(models: AuthModels, instituteId: Types.ObjectId, name: string) {
  try {
    await models.Institute.updateOne(
      { _id: instituteId, instituteId },
      { $setOnInsert: { name } },
      { upsert: true, timestamps: false, runValidators: true },
    );
  } catch (error) {
    // Concurrent creation can lose the unique-index race after another process has inserted the institute.
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 11000) ||
      !await models.Institute.exists({ _id: instituteId, instituteId })) {
      throw error;
    }
  }
}

export class BootstrapError extends Error {}

export async function bootstrapFirstAdmin(
  models: AuthModels,
  input: z.input<typeof inputSchema> & { instituteId: Types.ObjectId },
) {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    throw new BootstrapError(parsed.error.issues.map(({ path, message }) => path.join('.') + ' - ' + message).join('\n'));
  }

  const { instituteId } = input;
  const { instituteName, displayName, username, email, password } = parsed.data;
  const adminId = new Types.ObjectId();
  const passwordHash = await hashPassword(password);
  await ensureInstitute(models, instituteId, instituteName);

  try {
    await models.connection.transaction(async (session) => {
      const claim = await models.Institute.updateOne(
        { _id: instituteId, instituteId, bootstrapAdminId: { $exists: false }, 'settings.passwordLoginEnabled': true },
        { $set: { bootstrapAdminId: adminId } },
        { session },
      );
      if (claim.matchedCount !== 1 || await models.User.exists({ instituteId, role: 'admin' }).session(session)) {
        throw new BootstrapError('An administrator already exists or password sign-in is disabled for this institute.');
      }
      await models.User.create([{
        _id: adminId, instituteId, displayName, username, email, role: 'admin', passwordHash, mustChangePassword: true,
      }], { session });
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 11000) {
      throw new BootstrapError('The username or email is already in use.');
    }
    throw error;
  }
  return { adminId, username };
}
