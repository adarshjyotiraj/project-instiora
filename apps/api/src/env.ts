import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { z } from 'zod';
import { Types } from 'mongoose';

const booleanString = z.enum(['true', 'false']).transform((value) => value === 'true');
const httpUrl = z.string().url().refine((value) => {
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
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
  SMTP_URL: z.string().url().regex(/^smtps?:\/\//).optional(),
  SMTP_FROM: z.string().email().optional(),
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
});

export type ApiConfig = z.output<typeof envSchema>;

export function parseEnv(environment: NodeJS.ProcessEnv): ApiConfig {
  const data = { ...environment };
  for (const key of ['SMTP_URL', 'SMTP_FROM', 'SENTRY_DSN']) {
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
