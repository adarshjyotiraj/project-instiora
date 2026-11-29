import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createApp } from './app.js';
import { config } from './config.js';

test('malformed signed subjects return 401 before a database lookup', async () => {
  const previousSecret = config.jwtSecret;
  config.jwtSecret = 'isolated-test-secret';
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    for (const sub of ['invalid', { $ne: null }, 123, null, undefined]) {
      const token = jwt.sign({ role: 'student', ...(sub === undefined ? {} : { sub }) }, config.jwtSecret);
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(response.status, 401);
      assert.equal(typeof (await response.json()).message, 'string');
    }
  } finally {
    await new Promise(resolve => server.close(resolve));
    config.jwtSecret = previousSecret;
  }
});

test('oversized JSON returns 413 without consulting the database', async () => {
  const previousSecret = config.jwtSecret;
  config.jwtSecret = 'isolated-test-secret';
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'x'.repeat(33000) }),
    });
    assert.equal(response.status, 413);
    assert.equal(typeof (await response.json()).message, 'string');
  } finally {
    await new Promise(resolve => server.close(resolve));
    config.jwtSecret = previousSecret;
  }
});
