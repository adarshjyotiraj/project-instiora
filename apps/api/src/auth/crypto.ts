import { createHash, randomBytes } from 'node:crypto';
import { argon2id, hash, verify } from 'argon2';
import { jwtVerify, SignJWT } from 'jose';

export const accessLifetimeSeconds = 15 * 60;
export const refreshLifetimeMs = 7 * 24 * 60 * 60 * 1000;
export const resetLifetimeMs = 30 * 60 * 1000;

export const hashPassword = (password: string) => hash(password, {
  type: argon2id,
  memoryCost: 19 * 1024,
  timeCost: 2,
  parallelism: 1,
  hashLength: 32,
});

export const verifyPassword = (passwordHash: string, password: string) => verify(passwordHash, password);

export const createOpaqueToken = () => randomBytes(32).toString('base64url');
export const isOpaqueToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);
export const digestToken = (token: string) => createHash('sha256').update(token).digest('hex');

export interface AccessClaims {
  tenantId: string;
  userId: string;
  sessionId: string;
  version: number;
}

const issuer = 'instiora';
const audience = 'instiora-api';
const objectIdPattern = /^[a-f0-9]{24}$/;

export function signAccessToken(claims: AccessClaims, key: Uint8Array) {
  const issuedAt = Math.floor(Date.now() / 1000);
  return new SignJWT({ tid: claims.tenantId, sid: claims.sessionId, ver: claims.version })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(claims.userId)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + accessLifetimeSeconds)
    .sign(key);
}

export async function readAccessToken(
  token: string,
  key: Uint8Array,
  tenantId: string,
): Promise<AccessClaims | undefined> {
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ['HS256'],
      typ: 'JWT',
      issuer,
      audience,
      requiredClaims: ['sub', 'iat', 'exp', 'tid', 'sid', 'ver'],
    });
    const { sub, tid, sid, ver } = payload;
    if (
      tid !== tenantId ||
      typeof sub !== 'string' || !objectIdPattern.test(sub) ||
      typeof sid !== 'string' || !objectIdPattern.test(sid) ||
      typeof ver !== 'number' || !Number.isSafeInteger(ver) || ver < 0
    ) {
      return;
    }
    return { tenantId, userId: sub, sessionId: sid, version: ver };
  } catch {
    return;
  }
}
