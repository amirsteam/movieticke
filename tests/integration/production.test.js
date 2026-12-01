const path = require('path');
const { spawnSync } = require('child_process');
const { Writable } = require('stream');
const request = require('supertest');
const mongoose = require('mongoose');
const pino = require('pino');
const createApp = require('../../src/app');
const { REDACT } = require('../../src/utils/logger');
const { expectError } = require('../helpers');

/** Milestone 11: request ids, operator guard, health, headers, CORS guard, log redaction */

const app = createApp();
const ROOT = path.join(__dirname, '..', '..');

describe('request ids', () => {
  test('every response has an X-Request-Id, also on error bodies', async () => {
    const res = await request(app).get('/api/v1/nope');

    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
  });

  test('a well-formed incoming id is kept; a bad one is replaced', async () => {
    const kept = await request(app).get('/api/v1').set('X-Request-Id', 'lb-1234.abc');
    const replaced = await request(app).get('/api/v1').set('X-Request-Id', '<script>alert(1)</script>');

    expect(kept.headers['x-request-id']).toBe('lb-1234.abc');
    expect(replaced.headers['x-request-id']).not.toContain('<');
  });
});

describe('NoSQL operator guard', () => {
  test.each([
    ['a $-key in the body', { emailOrPhone: { $ne: null }, password: 'x' }],
    ['a nested $-key', { emailOrPhone: 'a@b.com', password: { nested: { $gt: '' } } }],
    ['a dotted key', { 'user.role': 'admin', emailOrPhone: 'a@b.com', password: 'x' }],
  ])('rejects %s with 400', async (_, body) => {
    const res = await request(app).post('/api/v1/auth/login').send(body);

    expectError(res, 400);
    expect(res.body.message).toMatch(/may not start with "\$" or contain "\."/);
  });

  test('rejects a $-key in the query string', async () => {
    expectError(await request(app).get('/api/v1/movies?$where=1'), 400);
  });
});

describe('health', () => {
  test('/health/live is always 200; /health/ready and /health check MongoDB', async () => {
    expect((await request(app).get('/health/live')).body).toMatchObject({ status: 'ok' });
    expect((await request(app).get('/health/ready')).body).toMatchObject({ status: 'ready', checks: { mongo: 'up' } });
    expect((await request(app).get('/health')).status).toBe(200);
  });

  test('/health/ready is 503 when MongoDB is down', async () => {
    jest.spyOn(mongoose.connection.db, 'admin').mockReturnValue({
      ping: () => Promise.reject(new Error('connection refused')),
    });

    const res = await request(app).get('/health/ready');

    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'unavailable', checks: { mongo: 'down' } });
  });
});

describe('headers', () => {
  test('helmet headers on, x-powered-by off', async () => {
    const res = await request(app).get('/api/v1');

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('configuration guards', () => {
  const loadConfig = (env) =>
    spawnSync(process.execPath, ['-e', "require('./src/config')"], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        PORT: '5000',
        MONGODB_URI: 'mongodb://localhost/x',
        JWT_SECRET: 'a',
        JWT_REFRESH_SECRET: 'b',
        TICKET_SECRET: 'c',
        DOTENV_CONFIG_PATH: path.join(ROOT, 'does-not-exist.env'),
        ...env,
      },
      encoding: 'utf8',
    });

  test('CORS credentials require an explicit origin list', () => {
    expect(loadConfig({ CORS_ORIGIN: '*', CORS_CREDENTIALS: 'true' }).stderr).toContain('CORS_CREDENTIALS=true requires');
    expect(loadConfig({ CORS_ORIGIN: 'https://tickets.example.np', CORS_CREDENTIALS: 'true' }).status).toBe(0);
  });

  test('TICKET_SECRET is required and must differ from the JWT secrets', () => {
    expect(loadConfig({ TICKET_SECRET: '' }).stderr).toContain('TICKET_SECRET');
    expect(loadConfig({ TICKET_SECRET: 'a' }).stderr).toContain('TICKET_SECRET must be different');
  });
});

describe('log redaction', () => {
  test('authorization headers, passwords, tokens and secrets never reach the log', () => {
    const lines = [];
    const sink = new Writable({
      write(chunk, encoding, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    const logger = pino({ redact: { paths: REDACT, censor: '[REDACTED]' } }, sink);

    logger.info({
      req: { headers: { authorization: 'Bearer eyJsecret', cookie: 'sid=1' } },
      body: { password: 'Hunter2!', refreshToken: 'rt-secret', token: 'link-secret' },
      gateway: { secretKey: 'khalti-secret', signature: 'sig-secret' },
    }, 'probe');

    const out = lines.join('');
    for (const secret of ['eyJsecret', 'sid=1', 'Hunter2!', 'rt-secret', 'link-secret', 'khalti-secret', 'sig-secret']) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('[REDACTED]');
  });
});
