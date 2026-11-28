import { createHash, ECDH } from 'node:crypto';
import { z } from 'zod';

// Browser push endpoints are capabilities. The worker only connects to known browser push services.
const exactPushHosts = new Set(['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com']);
const pushHostSuffixes = ['.push.apple.com', '.notify.windows.com'];

export function allowedPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return !/[\s\\]/u.test(endpoint) && url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
      (exactPushHosts.has(url.hostname) || pushHostSuffixes.some((suffix) => url.hostname.endsWith(suffix)));
  } catch {
    return false;
  }
}

export const endpointHash = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex');
const endpointSchema = z.string().max(4096).refine(allowedPushEndpoint, 'Use a valid browser push endpoint.');
const publicKeySchema = z.string().regex(/^[a-zA-Z0-9_-]{87}$/).refine((value) => {
  try {
    ECDH.convertKey(Buffer.from(value, 'base64url'), 'prime256v1');
    return true;
  } catch {
    return false;
  }
}, 'Use a valid push subscription key.');

export const subscriptionEndpointSchema = z.object({ endpoint: endpointSchema }).strict();
export const subscriptionSchema = subscriptionEndpointSchema.extend({
  expirationTime: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullish(),
  keys: z.object({ p256dh: publicKeySchema, auth: z.string().regex(/^[a-zA-Z0-9_-]{22}$/) }).strict(),
}).strict();

export function activeSubscriptionAt(now: Date) {
  return { $or: [{ expirationTime: null }, { expirationTime: { $gt: now.getTime() } }] };
}
