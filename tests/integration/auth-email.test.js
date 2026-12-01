const request = require('supertest');
const createApp = require('../../src/app');
const User = require('../../src/models/User.model');
const UserRepository = require('../../src/repositories/UserRepository');
const { sha256 } = require('../../src/utils/crypto');
const {
  DEFAULT_PASSWORD,
  createUser,
  authHeader,
  registerPayload,
  expectError,
  mail,
} = require('../helpers');

/**
 * Email verification and password reset (Milestone 2, scope item 7).
 * Links are read from MailService's in-memory outbox (console transport under NODE_ENV=test).
 */

const app = createApp();
const api = '/api/v1';
const NEW_PASSWORD = 'NewPassword456';

const login = (emailOrPhone, password = DEFAULT_PASSWORD) =>
  request(app).post(`${api}/auth/login`).send({ emailOrPhone, password });

/** Let fire-and-forget mail sends settle. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  mail.clear();
});

describe('email verification', () => {
  const verify = (token) => request(app).get(`${api}/auth/verify-email/${token}`);

  test('registration emails a link that verifies the address once', async () => {
    const payload = registerPayload();
    await request(app).post(`${api}/auth/register`).send(payload);
    await flush();
    const token = mail.linkToken(payload.email, 'verify-email');
    expect(mail.sentTo(payload.email)[0].text).toContain(`http://client.test/verify-email/${token}`);

    const res = await verify(token);

    expect(res.status).toBe(200);
    expect((await User.findOne({ email: payload.email })).isEmailVerified).toBe(true);
    expectError(await verify(token), 400); // consumed
  });

  test('stores only the hash of the verification token', async () => {
    const payload = registerPayload();
    await request(app).post(`${api}/auth/register`).send(payload);
    await flush();
    const token = mail.linkToken(payload.email, 'verify-email');

    const stored = await User.findOne({ email: payload.email }).select('+emailVerificationToken');

    expect(stored.emailVerificationToken).toBe(sha256(token));
  });

  test('rejects an expired token', async () => {
    const payload = registerPayload();
    await request(app).post(`${api}/auth/register`).send(payload);
    await flush();
    const token = mail.linkToken(payload.email, 'verify-email');
    await User.updateOne({ email: payload.email }, { emailVerificationExpires: new Date(Date.now() - 1000) });

    expectError(await verify(token), 400);
  });

  test('rejects an unknown token with 400 and a malformed one with 422', async () => {
    expectError(await verify('a'.repeat(43)), 400);
    expectError(await verify('bad!token'), 422);
  });

  describe('POST /auth/resend-verification', () => {
    test('sends a new link and invalidates the previous one', async () => {
      const payload = registerPayload();
      const registered = await request(app).post(`${api}/auth/register`).send(payload);
      await flush();
      const first = mail.linkToken(payload.email, 'verify-email');

      const res = await request(app)
        .post(`${api}/auth/resend-verification`)
        .set('Authorization', `Bearer ${registered.body.data.accessToken}`);
      await flush();

      expect(res.status).toBe(200);
      const second = mail.linkToken(payload.email, 'verify-email');
      expect(second).not.toBe(first);
      expectError(await verify(first), 400);
      expect((await verify(second)).status).toBe(200);
    });

    test('returns 400 when already verified', async () => {
      const user = await createUser({ isEmailVerified: true });

      const res = await request(app).post(`${api}/auth/resend-verification`).set(authHeader(user));

      expectError(res, 400);
    });

    test('requires authentication', async () => {
      expectError(await request(app).post(`${api}/auth/resend-verification`), 401);
    });
  });
});

describe('password reset', () => {
  const forgot = (email) => request(app).post(`${api}/auth/forgot-password`).send({ email });
  const reset = (token, password = NEW_PASSWORD, confirmPassword = password) =>
    request(app).post(`${api}/auth/reset-password/${token}`).send({ password, confirmPassword });

  test('answers identically for known and unknown emails, and only mails the known one', async () => {
    const user = await createUser();

    const known = await forgot(user.email);
    const unknown = await forgot('nobody@example.com');
    await flush();

    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual(known.body);
    expect(mail.sentTo(user.email)).toHaveLength(1);
    expect(mail.sentTo('nobody@example.com')).toHaveLength(0);
  });

  test('does not mail a deactivated user', async () => {
    const user = await createUser({ isActive: false });

    expect((await forgot(user.email)).status).toBe(200);
    await flush();

    expect(mail.sentTo(user.email)).toHaveLength(0);
  });

  test('resets the password, ends every session, clears a lock, and works once', async () => {
    const user = await createUser();
    const { refreshToken } = (await login(user.email)).body.data;
    await User.updateOne({ _id: user._id }, { loginAttempts: 5, lockUntil: new Date(Date.now() + 3600000) });
    await forgot(user.email);
    await flush();
    const token = mail.linkToken(user.email, 'reset-password');

    const res = await reset(token);

    expect(res.status).toBe(200);
    expect(await UserRepository.getSessions(user._id)).toHaveLength(0);
    expectError(await request(app).post(`${api}/auth/refresh-token`).send({ refreshToken }), 401);
    expectError(await login(user.email), 401);
    expect((await login(user.email, NEW_PASSWORD)).status).toBe(200);
    expectError(await reset(token, 'Another789'), 400); // consumed
  });

  test('rejects an expired token', async () => {
    const user = await createUser();
    await forgot(user.email);
    await flush();
    const token = mail.linkToken(user.email, 'reset-password');
    await User.updateOne({ _id: user._id }, { passwordResetExpires: new Date(Date.now() - 1000) });

    expectError(await reset(token), 400);
  });

  test('validates the new password', async () => {
    const user = await createUser();
    await forgot(user.email);
    await flush();
    const token = mail.linkToken(user.email, 'reset-password');

    expectError(await reset(token, 'weak'), 422);
    expectError(await reset(token, NEW_PASSWORD, 'Mismatch789'), 422);
  });
});
