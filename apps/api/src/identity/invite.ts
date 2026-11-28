import { oidcProviderNames, type OidcProviderName } from '@instiora/shared';
import { Schema, type ClientSession, type Connection, type Model, type Types } from 'mongoose';
import { createOpaqueToken, digestToken } from '../auth/crypto.js';

export const inviteProviderChoices = ['any', ...oidcProviderNames] as const;
export type InviteProviderChoice = (typeof inviteProviderChoices)[number];
export const inviteChannels = ['print', 'email', 'sms'] as const;
export type InviteChannel = (typeof inviteChannels)[number];

export interface IdentityInvite {
  _id: Types.ObjectId;
  instituteId: Types.ObjectId;
  userId: Types.ObjectId;
  email?: string;
  username: string;
  provider: InviteProviderChoice;
  createdBy: Types.ObjectId;
  channel: InviteChannel;
  tokenHash: string;
  status: 'pending' | 'consumed' | 'revoked';
  expiresAt: Date;
  createdAt: Date;
  consumedAt?: Date;
  revokedAt?: Date;
}

const ref = { type: Schema.Types.ObjectId, required: true, immutable: true } as const;
const inviteSchema = new Schema<IdentityInvite>({
  instituteId: ref,
  userId: ref,
  email: { type: String, immutable: true, lowercase: true, trim: true },
  username: { type: String, required: true, immutable: true },
  provider: { type: String, required: true, immutable: true, enum: inviteProviderChoices },
  createdBy: ref,
  channel: { type: String, required: true, immutable: true, enum: inviteChannels },
  tokenHash: { type: String, required: true, immutable: true, select: false },
  status: { type: String, required: true, default: 'pending', enum: ['pending', 'consumed', 'revoked'] },
  expiresAt: { type: Date, required: true, immutable: true },
  consumedAt: Date,
  revokedAt: Date,
}, { collection: 'identity_invites', timestamps: true, strict: 'throw', autoIndex: true });
inviteSchema.index({ instituteId: 1, tokenHash: 1 }, { unique: true });
inviteSchema.index({ instituteId: 1, userId: 1 }, {
  unique: true, partialFilterExpression: { status: 'pending' },
});
inviteSchema.index({ instituteId: 1, createdAt: -1, _id: -1 });

export type IdentityInviteModel = Model<IdentityInvite>;

export function getIdentityInviteModel(connection: Connection): IdentityInviteModel {
  return (connection.models.IdentityInvite as IdentityInviteModel | undefined) ?? connection.model('IdentityInvite', inviteSchema);
}

export async function issueIdentityInvite(
  invites: IdentityInviteModel,
  recipient: Pick<IdentityInvite, 'instituteId' | 'userId' | 'username' | 'email' | 'provider' | 'createdBy' | 'channel'>,
  ttlDays: number,
  session: ClientSession,
) {
  const now = new Date();
  const { instituteId, userId } = recipient;
  await invites.updateOne({ instituteId, userId, status: 'pending', expiresAt: { $lte: now } }, {
    $set: { status: 'revoked', revokedAt: now },
  }, { session });
  const code = createOpaqueToken();
  const [invite] = await invites.create([{
    ...recipient, tokenHash: digestToken(code), expiresAt: new Date(now.getTime() + ttlDays * 86_400_000),
  }], { session });
  return { invite: invite!, code };
}

export async function consumeIdentityInvite(invites: IdentityInviteModel, input: {
  instituteId: Types.ObjectId;
  provider: OidcProviderName;
  tokenHash: string;
  now?: Date;
  session: ClientSession;
}): Promise<{ userId: Types.ObjectId; email?: string } | null> {
  const { instituteId, provider, tokenHash, now = new Date(), session } = input;
  return invites.findOneAndUpdate({
    instituteId, provider: { $in: [provider, 'any'] }, tokenHash, status: 'pending', expiresAt: { $gt: now },
  }, { $set: { status: 'consumed', consumedAt: now } }, { session })
    .select({ _id: 0, userId: 1, email: 1 }).lean();
}

export function inviteResponse({ _id, userId, email, username, provider, createdBy, channel, status, expiresAt, createdAt }: IdentityInvite) {
  return {
    id: _id.toString(), userId: userId.toString(), email, username, provider, createdBy: createdBy.toString(), channel,
    expiresAt, createdAt,
    status: status === 'pending' && expiresAt.getTime() <= Date.now() ? 'expired' as const : status,
  };
}
