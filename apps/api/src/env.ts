import { oidcProviderNames, type OidcProviderName } from '@instiora/shared';
import { createECDH } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';
import { Types } from 'mongoose';

const booleanString = z.enum(['true', 'false']).transform((value) => value === 'true');
const httpUrl = z.string().url().refine((value) => {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}, 'Use an HTTP(S) URL without credentials, a query or a fragment');

const originSchema = httpUrl.transform((value) => new URL(value)).refine(
  (value) => value.pathname === '/',
  'Allowlisted origins must omit the path',
).transform((value) => value.origin);
const originList = z.string().transform((value) => value.split(',').map((origin) => origin.trim()))
  .pipe(z.array(originSchema).nonempty());

const timeZoneSchema = z.string().max(100).refine((timeZone) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}, 'Use an IANA time zone such as Asia/Kolkata');

const vapidSubject = z.string().max(254).refine((value) => {
  if (value.startsWith('mailto:')) return z.string().email().safeParse(value.slice(7)).success;
  return value.startsWith('https://') && httpUrl.safeParse(value).success;
}, 'Use a mailto: or HTTPS VAPID contact');

const envSchema = z.object({
  INSTITUTE_TIME_ZONE: timeZoneSchema.default('Asia/Kolkata'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z.string().min(1).regex(/^mongodb(?:\+srv)?:\/\//),
  REDIS_URL: z.string().url().regex(/^rediss?:\/\//),
  TENANT_INSTITUTE_ID: z.string().regex(/^[a-f0-9]{24}$/i).transform((value) => new Types.ObjectId(value)),
  JWT_SECRET: z.string().regex(/^[a-f0-9]{64}$/i, 'Generate a 32-byte random secret in hex'),
  COOKIE_SECURE: booleanString.default('true'),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(4).default(0),
  WEB_ORIGINS: originList,
  STUDENT_WEB_URL: httpUrl.transform((value) => new URL(value.endsWith('/') ? value : value + '/')),
  STAFF_WEB_URL: httpUrl.transform((value) => new URL(value.endsWith('/') ? value : value + '/')),
  S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, 'Use a DNS-compatible bucket name').optional(),
  S3_REGION: z.string().trim().min(1).default('us-east-1'),
  S3_ENDPOINT: originSchema.optional(),
  S3_PUBLIC_ENDPOINT: originSchema.optional(),
  S3_FORCE_PATH_STYLE: booleanString.default('false'),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  SMTP_URL: z.string().url().regex(/^smtps?:\/\//).optional(),
  SMTP_FROM: z.string().email().optional(),
  VAPID_SUBJECT: vapidSubject.optional(),
  VAPID_PUBLIC_KEY: z.string().regex(/^[a-zA-Z0-9_-]{87}$/).optional(),
  VAPID_PRIVATE_KEY: z.string().regex(/^[a-zA-Z0-9_-]{43}$/).optional(),
  GOOGLE_OIDC_CLIENT_ID: z.string().trim().min(1).max(512).optional(),
  GOOGLE_OIDC_CLIENT_SECRET: z.string().min(1).max(512).optional(),
  GOOGLE_OIDC_REDIRECT_URI: httpUrl.transform((value) => new URL(value)).optional(),
  MICROSOFT_OIDC_CLIENT_ID: z.string().trim().min(1).max(512).optional(),
  MICROSOFT_OIDC_CLIENT_SECRET: z.string().min(1).max(512).optional(),
  MICROSOFT_OIDC_REDIRECT_URI: httpUrl.transform((value) => new URL(value)).optional(),
  TWILIO_ACCOUNT_SID: z.string().regex(/^AC[a-fA-F0-9]{32}$/).optional(),
  TWILIO_AUTH_TOKEN: z.string().regex(/^[a-fA-F0-9]{32}$/).optional(),
  TWILIO_FROM_NUMBER: z.string().regex(/^\+[1-9]\d{7,14}$/).optional(),
  SENTRY_DSN: z.string().url().optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
}).superRefine((value, context) => {
  const issue = (path: string, message: string) => context.addIssue({
    code: z.ZodIssueCode.custom,
    path: [path],
    message,
  });
  if (Boolean(value.SMTP_URL) !== Boolean(value.SMTP_FROM)) {
    issue('SMTP_URL', 'Configure both SMTP_URL and SMTP_FROM for password reset delivery');
  }
  if (Boolean(value.S3_ACCESS_KEY_ID) !== Boolean(value.S3_SECRET_ACCESS_KEY)) {
    issue('S3_ACCESS_KEY_ID', 'Configure both object storage key settings or use the AWS credential chain');
  }
  if ((value.S3_ENDPOINT || value.S3_PUBLIC_ENDPOINT || value.S3_ACCESS_KEY_ID || value.S3_SECRET_ACCESS_KEY) && !value.S3_BUCKET) {
    issue('S3_BUCKET', 'Configure a bucket to enable object storage');
  }
  if (value.NODE_ENV === 'production' && [value.S3_ENDPOINT, value.S3_PUBLIC_ENDPOINT].some((url) => url?.startsWith('http:'))) {
    issue('S3_ENDPOINT', 'Production object storage endpoints require HTTPS');
  }
  const { VAPID_SUBJECT: contact, VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey } = value;
  if (contact || publicKey || privateKey) {
    if (!contact || !publicKey || !privateKey) {
      issue('VAPID_SUBJECT', 'Configure the VAPID contact and both keys for browser push');
    } else {
      try {
        const key = createECDH('prime256v1');
        key.setPrivateKey(Buffer.from(privateKey, 'base64url'));
        if (key.getPublicKey().toString('base64url') !== publicKey) throw new Error();
      } catch {
        issue('VAPID_PUBLIC_KEY', 'Use a matching VAPID key pair');
      }
    }
  }
  if ([value.TWILIO_ACCOUNT_SID, value.TWILIO_AUTH_TOKEN, value.TWILIO_FROM_NUMBER].some(Boolean) &&
      ![value.TWILIO_ACCOUNT_SID, value.TWILIO_AUTH_TOKEN, value.TWILIO_FROM_NUMBER].every(Boolean)) {
    issue('TWILIO_ACCOUNT_SID', 'Configure all three Twilio settings for SMS delivery');
  }
  for (const provider of oidcProviderNames) {
    const prefix = provider === 'google' ? 'GOOGLE_OIDC' : 'MICROSOFT_OIDC';
    const clientId = value[`${prefix}_CLIENT_ID`];
    const secret = value[`${prefix}_CLIENT_SECRET`];
    const redirect = value[`${prefix}_REDIRECT_URI`];
    if (clientId || secret || redirect) {
      if (!clientId) issue(`${prefix}_CLIENT_ID`, 'Configure the provider client ID');
      if (!secret) issue(`${prefix}_CLIENT_SECRET`, 'Configure the provider client secret');
      if (!redirect) issue(`${prefix}_REDIRECT_URI`, 'Configure the provider redirect URI');
    }
    if (redirect) {
      if (!value.WEB_ORIGINS.includes(redirect.origin)) {
        issue(`${prefix}_REDIRECT_URI`, 'The public URL origin must be in WEB_ORIGINS');
      }
      if (redirect.pathname !== `/api/v1/identity/oidc/${provider}/callback`) {
        issue(`${prefix}_REDIRECT_URI`, 'Use the provider callback path');
      }
      if ([value.STUDENT_WEB_URL, value.STAFF_WEB_URL].some((url) =>
        url.hostname !== redirect.hostname || url.protocol !== redirect.protocol)) {
        issue(`${prefix}_REDIRECT_URI`, 'The callback and both portals must share a host and protocol');
      }
      if (redirect.hostname !== 'localhost' && redirect.protocol !== 'https:') {
        issue(`${prefix}_REDIRECT_URI`, 'Use HTTPS or HTTP localhost for development');
      }
    }
  }

  for (const [key, url] of [
    ['STUDENT_WEB_URL', value.STUDENT_WEB_URL],
    ['STAFF_WEB_URL', value.STAFF_WEB_URL],
  ] as const) {
    if (!value.WEB_ORIGINS.includes(url.origin)) issue(key, 'The public URL origin must be in WEB_ORIGINS');
    if (value.NODE_ENV === 'production' && url.protocol !== 'https:') issue(key, 'Production requires HTTPS');
  }

  if (value.NODE_ENV === 'production') {
    if (!value.COOKIE_SECURE) issue('COOKIE_SECURE', 'Production requires secure cookies');
    if (!value.SMTP_URL) issue('SMTP_URL', 'Production requires a password reset mail server');
    if (value.WEB_ORIGINS.some((origin) => !origin.startsWith('https://'))) {
      issue('WEB_ORIGINS', 'Production requires HTTPS origins');
    }
  }
}).transform((value) => {
  const {
    GOOGLE_OIDC_CLIENT_ID, GOOGLE_OIDC_CLIENT_SECRET, GOOGLE_OIDC_REDIRECT_URI,
    MICROSOFT_OIDC_CLIENT_ID, MICROSOFT_OIDC_CLIENT_SECRET, MICROSOFT_OIDC_REDIRECT_URI,
    S3_BUCKET, S3_REGION, S3_ENDPOINT, S3_PUBLIC_ENDPOINT, S3_FORCE_PATH_STYLE, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
    ...config
  } = value;
  const oidc: Partial<Record<OidcProviderName, { clientId: string; clientSecret: string; redirectUri: URL }>> = {};
  if (GOOGLE_OIDC_CLIENT_ID && GOOGLE_OIDC_CLIENT_SECRET && GOOGLE_OIDC_REDIRECT_URI) {
    oidc.google = {
      clientId: GOOGLE_OIDC_CLIENT_ID, clientSecret: GOOGLE_OIDC_CLIENT_SECRET, redirectUri: GOOGLE_OIDC_REDIRECT_URI,
    };
  }
  if (MICROSOFT_OIDC_CLIENT_ID && MICROSOFT_OIDC_CLIENT_SECRET && MICROSOFT_OIDC_REDIRECT_URI) {
    oidc.microsoft = {
      clientId: MICROSOFT_OIDC_CLIENT_ID, clientSecret: MICROSOFT_OIDC_CLIENT_SECRET,
      redirectUri: MICROSOFT_OIDC_REDIRECT_URI,
    };
  }
  const s3 = S3_BUCKET && {
    bucket: S3_BUCKET, region: S3_REGION, endpoint: S3_ENDPOINT,
    publicEndpoint: S3_PUBLIC_ENDPOINT, forcePathStyle: S3_FORCE_PATH_STYLE,
    credentials: S3_ACCESS_KEY_ID && S3_SECRET_ACCESS_KEY
      ? { accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY }
      : undefined,
  };
  return { ...config, oidc, s3 };
});

export type ApiConfig = z.output<typeof envSchema>;

export function parseEnv(environment: NodeJS.ProcessEnv): ApiConfig {
  const data = { ...environment };
  for (const key of [
    'SMTP_URL', 'SMTP_FROM', 'SENTRY_DSN',
    'S3_BUCKET', 'S3_REGION', 'S3_ENDPOINT', 'S3_PUBLIC_ENDPOINT', 'S3_FORCE_PATH_STYLE', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY',
    'VAPID_SUBJECT', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY',
    'GOOGLE_OIDC_CLIENT_ID', 'GOOGLE_OIDC_CLIENT_SECRET', 'GOOGLE_OIDC_REDIRECT_URI',
    'MICROSOFT_OIDC_CLIENT_ID', 'MICROSOFT_OIDC_CLIENT_SECRET', 'MICROSOFT_OIDC_REDIRECT_URI',
    'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER',
  ]) {
    if (data[key] === '') delete data[key];
  }
  const parsed = envSchema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues.map(({ path, message }) => path.join('.') + ' - ' + message);
    throw new Error('Invalid API configuration\n' + issues.join('\n'));
  }
  return parsed.data;
}

export function loadEnvironment(): NodeJS.ProcessEnv {
  loadDotenv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
  return process.env;
}
