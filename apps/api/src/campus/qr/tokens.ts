import { createHmac } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import type { QrSession } from './models.js';

const audience = 'instiora-qr-attendance';
const issuer = 'instiora';
const tokenType = 'instiora-qr+jwt';
const periodSeconds = 25;
const objectId = /^[a-f\d]{24}$/;

export function createQrTokens(jwtSecret: string, instituteId: string) {
  const key = createHmac('sha256', jwtSecret).update('instiora:qr-attendance:v1').digest();

  return {
    async issue(window: QrSession, now: Date) {
      const openedAt = Math.floor(window.openedAt.getTime() / 1000);
      const windowEnd = Math.floor(window.expiresAt.getTime() / 1000);
      const elapsed = Math.floor(now.getTime() / 1000) - openedAt;
      const issuedAt = openedAt + Math.floor(elapsed / periodSeconds) * periodSeconds;
      const expiresAt = Math.min(windowEnd, issuedAt + periodSeconds);
      const token = await new SignJWT({ tid: instituteId })
        .setProtectedHeader({ alg: 'HS256', typ: tokenType })
        .setIssuer(issuer)
        .setAudience(audience)
        .setSubject(window._id.toHexString())
        .setJti(window.generation.toHexString())
        .setIssuedAt(issuedAt)
        .setNotBefore(issuedAt)
        .setExpirationTime(expiresAt)
        .sign(key);
      const codeExpiresAt = new Date(expiresAt * 1000);
      return { token, codeExpiresAt };
    },
    async verify(token: string, now: Date) {
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ['HS256'], issuer, audience, typ: tokenType, currentDate: now,
          requiredClaims: ['sub', 'tid', 'jti', 'nbf', 'iat', 'exp'],
        });
        const { sub, tid, jti } = payload;
        if (tid === instituteId && sub && objectId.test(sub) && jti && objectId.test(jti)) {
          return { sessionId: sub, generation: jti };
        }
      } catch {
        return;
      }
    },
  };
}
