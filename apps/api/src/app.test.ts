import { Router } from 'express';
import { MemoryStore } from 'express-rate-limit';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { parseEnv } from './env.js';
import { createLogger } from './observability.js';

const developmentEnv = {
  NODE_ENV: 'test',
  MONGODB_URI: 'mongodb://localhost/instiora',
  REDIS_URL: 'redis://localhost:6379',
  TENANT_INSTITUTE_ID: '111111111111111111111111',
  JWT_SECRET: '1'.repeat(64),
  COOKIE_SECURE: 'false',
  WEB_ORIGINS: 'http://localhost:5173,http://localhost:5174',
  STUDENT_WEB_URL: 'http://localhost:5173',
  STAFF_WEB_URL: 'http://localhost:5174/staff/',
  LOG_LEVEL: 'silent',
};
const config = parseEnv(developmentEnv);

function appWithReadiness(checkReadiness: () => Promise<boolean>, auditRejectedLogin?: (id: string) => Promise<void>) {
  const auth = Router();
  auth.post('/login', (_req, res) => { res.sendStatus(204); });
  return createApp({
    config, auth, logger: createLogger(config), checkReadiness,
    createRateLimitStore: () => new MemoryStore(), auditRejectedLogin,
  });
}

describe('API foundation', () => {
  it('exposes liveness independently of readiness and handles a failed dependency', async () => {
    const app = appWithReadiness(async () => { throw new Error('dependency details'); });
    await request(app).get('/healthz').expect(200, { status: 'ok' });
    await request(app).get('/readyz').expect(503, { status: 'unavailable' });
    await request(appWithReadiness(async () => true)).get('/readyz').expect(200, { status: 'ready' });
  });

  it('returns consistent request IDs and avoids exposing malformed body contents', async () => {
    const app = appWithReadiness(async () => true);
    const result = await request(app).post('/api/auth/login').type('json').send('{secret');
    expect(result.status).toBe(400);
    expect(result.headers['x-request-id']).toBe(result.body.error.requestId);
    expect(result.body.error.code).toBe('INVALID_JSON');
    expect(result.text).not.toContain('{secret');
    await request(app).get('/api/does-not-exist').expect(404);
  });

  it('blocks malformed Mongo keys and writes from unapproved browser origins', async () => {
    const app = appWithReadiness(async () => true);
    const invalid = await request(app).post('/api/auth/login').send({ identifier: { $ne: '' } });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('INVALID_KEYS');
    await request(app).post('/api/auth/login').set('Origin', 'https://other.example').send({}).expect(403);
    await request(app).post('/api/auth/login').set('Origin', 'http://localhost:5173').send({})
      .expect('Access-Control-Allow-Origin', 'http://localhost:5173').expect(204);
  });

  it('rate limits repeated password attempts and returns a structured error', async () => {
    const auditIds: string[] = [];
    const app = appWithReadiness(async () => true, async (id) => { auditIds.push(id); });
    for (let count = 0; count < 15; count++) {
      await request(app).post('/api/auth/login').send({}).expect(204);
    }
    const throttled = await request(app).post('/api/auth/login').send({}).expect(429);
    expect(throttled.body.error.code).toBe('RATE_LIMITED');
    expect(throttled.headers['retry-after']).toBeDefined();
    expect(auditIds).toEqual([throttled.body.error.requestId]);
  });

  it('audits rejected login requests at the origin, parser, and field-name checks', async () => {
    const auditIds: string[] = [];
    const app = appWithReadiness(async () => true, async (id) => { auditIds.push(id); });
    const disallowed = await request(app).post('/api/auth/login').set('Origin', 'https://other.example').expect(403);
    const malformed = await request(app).post('/api/auth/login').type('json').send('{invalid').expect(400);
    const invalid = await request(app).post('/api/auth/login').send({ $where: '' }).expect(400);
    await request(app).post('/api/auth/forgot-password').type('json').send('{invalid').expect(400);
    expect(auditIds).toEqual([disallowed, malformed, invalid].map((result) => result.body.error.requestId));
  });

  it('rejects non-HTTPS, insecure cookies and missing SMTP in production', () => {
    expect(() => parseEnv({ ...developmentEnv, NODE_ENV: 'production' })).toThrow(
      expect.objectContaining({ message: expect.stringMatching(/COOKIE_SECURE[^]*SMTP_URL/) }),
    );
  });
});
