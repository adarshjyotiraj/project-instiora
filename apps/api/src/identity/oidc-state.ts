import { oidcProviderNames, type OidcProviderName } from '@instiora/shared';
import { Schema, type Connection, type Model, type Types } from 'mongoose';
import type { AccessClaims } from '../auth/crypto.js';

export const oidcPortals = ['student', 'staff'] as const;
export const oidcOperations = ['signin', 'link', 'reauth'] as const;
export type OidcPortal = (typeof oidcPortals)[number];
export type OidcOperation = (typeof oidcOperations)[number];
export type OidcSessionProof = Pick<AccessClaims, 'sessionId' | 'userId' | 'version'>;

export interface OidcState {
  instituteId: Types.ObjectId;
  provider: OidcProviderName;
  portal: OidcPortal;
  operation: OidcOperation;
  stateHash: string;
  browserHash: string;
  verifier: string;
  nonce: string;
  createdAt: Date;
  expiresAt: Date;
  inviteHash?: string;
  proof?: OidcSessionProof;
}

const proofSchema = new Schema<OidcSessionProof>({
  sessionId: { type: String, required: true },
  userId: { type: String, required: true },
  version: { type: Number, required: true },
}, { _id: false, strict: 'throw' });

const stateSchema = new Schema<OidcState>({
  instituteId: { type: Schema.Types.ObjectId, required: true },
  provider: { type: String, required: true, enum: oidcProviderNames },
  portal: { type: String, required: true, enum: oidcPortals },
  operation: { type: String, required: true, enum: oidcOperations },
  stateHash: { type: String, required: true },
  browserHash: { type: String, required: true },
  verifier: { type: String, required: true, select: false },
  nonce: { type: String, required: true, select: false },
  createdAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
  inviteHash: { type: String, select: false },
  proof: { type: proofSchema, select: false },
}, { collection: 'oidc_states', strict: 'throw', autoIndex: true });

stateSchema.index({ instituteId: 1, stateHash: 1 }, { unique: true });
stateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export function createOidcStateModel(connection: Connection): Model<OidcState> {
  return (connection.models.OidcState as Model<OidcState> | undefined) ?? connection.model('OidcState', stateSchema);
}
