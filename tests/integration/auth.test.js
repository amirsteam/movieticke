const request = require('supertest');
const jwt = require('jsonwebtoken');
const createApp = require('../../src/app');
const config = require('../../src/config');
const express = require('express');
const User = require('../../src/models/User.model');
const UserRepository = require('../../src/repositories/UserRepository');
const { optionalAuth } = require('../../src/middlewares/auth');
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
 * Integration tests for /api/v1/auth: registration, login, sessions (refresh tokens),
 * profile and password change. Email verification and password reset are in
 * auth-email.test.js, admin routes in admin.test.js.
 */

const app = createApp();
const api = '/api/v1';

/** Freeze Date.now (used by jsonwebtoken for iat) so tokens issued in one test share a timestamp. */
const freezeTime = () => {
  const now = Date.now();
  jest.spyOn(Date, 'now').mockReturnValue(now);
};

const login = (emailOrPhone, password = DEFAULT_PASSWORD) =>
  request(app).post(`${api}/auth/login`).send({ emailOrPhone, password });

/** Sign a token like the app does, with overrides, for negative tests. */
const signAccess = (user, payload = {}) =>
  jwt.sign(
    { userId: user._id.toString(), type: 'access', ...payload },
    config.jwt.secret,
    payload.exp ? {} : { expiresIn: config.jwt.accessTokenExpiry }
  );

beforeEach(() => {
  mail.clear();
});

// =====================================================================
// POST /auth/register
// =====================================================================
describe('POST /auth/register', () => {
  test('creates a customer and returns tokens without the password', async () => {
    const payload = registerPayload();

    const res = await request(app).post(`${api}/auth/register`).send(payload);

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.accessToken).toEqual(expect.any(String));
    expect(res.body.data.refreshToken).toEqual(expect.any(String));
    expect(res.body.data.user).toMatchObject({
      email: payload.email,
      phone: payload.phone,
      role: 'customer',
      preferredLanguage: 'ne',
      isActive: true,
      isEmailVerified: false,
    });
    expect(res.body.data.user.password).toBeUndefined();

    const stored = await User.findOne({ email: payload.email }).select('+password');
    expect(stored.password).not.toBe(payload.password);
    expect(await stored.comparePassword(payload.password)).toBe(true);
    expect(await UserRepository.getSessions(stored._id)).toHaveLength(1);
    expect(mail.linkToken(payload.email, 'verify-email')).toEqual(expect.any(String));
  });

  test('the returned access token works on GET /auth/me', async () => {
    const res = await request(app).post(`${api}/auth/register`).send(registerPayload());

    const me = await request(app)
      .get(`${api}/auth/me`)
      .set('Authorization', `Bearer ${res.body.data.accessToken}`);

    expect(me.status).toBe(200);
    expect(me.body.data.user._id).toBe(res.body.data.user._id);
  });

  test('rejects self-registration as admin', async () => {
    const payload = registerPayload({ role: 'admin' });

    const res = await request(app).post(`${api}/auth/register`).send(payload);

    expectError(res, 422);
    expect(await User.countDocuments({ email: payload.email })).toBe(0);
  });

  test('rejects a duplicate email with 409', async () => {
    const existing = await createUser();

    const res = await request(app)
      .post(`${api}/auth/register`)
      .send(registerPayload({ email: existing.email }));

    expectError(res, 409);
  });

  test('rejects a duplicate phone with 409', async () => {
    const existing = await createUser();

    const res = await request(app)
      .post(`${api}/auth/register`)
      .send(registerPayload({ phone: existing.phone }));

    expectError(res, 409);
  });

  test('returns 422 with per-field errors for invalid input', async () => {
    const res = await request(app)
      .post(`${api}/auth/register`)
      .send(
        registerPayload({
          phone: '9612345678',
          password: 'weakpass',
          confirmPassword: 'different',
        })
      );

    expectError(res, 422);
    const fields = res.body.errors.map((e) => e.field);
    expect(fields).toEqual(expect.arrayContaining(['phone', 'password', 'confirmPassword']));
  });

  // Regression: Milestone 1, scope item 8 (the model regex rejected plus addressing).
  test('accepts an email with plus addressing', async () => {
    const res = await request(app)
      .post(`${api}/auth/register`)
      .send(registerPayload({ email: 'ram+movies@example.com' }));

    expect(res.status).toBe(201);
  });

  // Regression: Milestone 1, scope item 8 (the model regex rejected TLDs longer than 3 letters).
  test('accepts an email with a long TLD', async () => {
    const res = await request(app)
      .post(`${api}/auth/register`)
      .send(registerPayload({ email: 'sita@example.info' }));

    expect(res.status).toBe(201);
  });

  test('stores only a SHA-256 hash of the refresh token', async () => {
    const payload = registerPayload();
    const res = await request(app).post(`${api}/auth/register`).send(payload);

    const stored = await User.findOne({ email: payload.email });
    const sessions = await UserRepository.getSessions(stored._id);
    expect(sessions.map((s) => s.tokenHash)).toEqual([sha256(res.body.data.refreshToken)]);
    expect(JSON.stringify(sessions)).not.toContain(res.body.data.refreshToken);
  });

  // Regression: the expiry used to be parsed as days from JWT_REFRESH_EXPIRY ('12h' -> 12 days).
  test('stores the refresh-token expiry from the token exp claim', async () => {
    const original = config.jwt.refreshTokenExpiry;
    config.jwt.refreshTokenExpiry = '12h';
    try {
      const payload = registerPayload();
      const res = await request(app).post(`${api}/auth/register`).send(payload);

      const { exp } = jwt.decode(res.body.data.refreshToken);
      const stored = await User.findOne({ email: payload.email });
      const [session] = await UserRepository.getSessions(stored._id);
      const storedExpiry = session.expiresAt.getTime();
      expect(Math.abs(storedExpiry - exp * 1000)).toBeLessThan(60 * 1000);
    } finally {
      config.jwt.refreshTokenExpiry = original;
    }
  });
});

// =====================================================================
// POST /auth/login
// =====================================================================
describe('POST /auth/login', () => {
  test('logs in with email (case-insensitive) and returns tokens', async () => {
    const user = await createUser();

    const res = await login(user.email.toUpperCase());

    expect(res.status).toBe(200);
    expect(res.body.data.user._id).toBe(user._id.toString());
    expect(res.body.data.user.password).toBeUndefined();
    expect(res.body.data.accessToken).toEqual(expect.any(String));
    expect(res.body.data.refreshToken).toEqual(expect.any(String));
  });

  test('logs in with phone and records lastLogin', async () => {
    const user = await createUser();

    const res = await login(user.phone);

    expect(res.status).toBe(200);
    const stored = await User.findById(user._id);
    expect(stored.lastLogin).toBeInstanceOf(Date);
    expect(await UserRepository.getSessions(user._id)).toHaveLength(1);
  });

  test('returns the same 401 for a wrong password and an unknown user', async () => {
    const user = await createUser();

    const wrongPassword = await login(user.email, 'WrongPassword1');
    const unknownUser = await login('nobody@example.com');

    expectError(wrongPassword, 401);
    expectError(unknownUser, 401);
    expect(wrongPassword.body.message).toBe(unknownUser.body.message);
  });

  test('returns 422 when fields are missing', async () => {
    const res = await request(app).post(`${api}/auth/login`).send({ emailOrPhone: 'a@b.com' });

    expectError(res, 422);
  });

  test('locks the account after 5 failed attempts', async () => {
    const user = await createUser();

    for (let i = 0; i < 5; i += 1) {
      expectError(await login(user.email, 'WrongPassword1'), 401);
    }

    const stored = await User.findById(user._id);
    expect(stored.isLocked).toBe(true);

    const res = await login(user.email);
    expectError(res, 401);
    expect(res.body.message).toMatch(/locked/i);
  });

  test('rejects a deactivated user', async () => {
    const user = await createUser({ isActive: false });

    expectError(await login(user.email), 401);
  });

  // Regression: body-parser errors used to become 500 outside development.
  test('returns 400 for a malformed JSON body', async () => {
    const res = await request(app)
      .post(`${api}/auth/login`)
      .set('Content-Type', 'application/json')
      .send('{"emailOrPhone": ');

    expectError(res, 400);
  });
});

// =====================================================================
// POST /auth/refresh-token
// =====================================================================
describe('POST /auth/refresh-token', () => {
  test('returns a new token pair whose access token works', async () => {
    const user = await createUser();
    const { refreshToken } = (await login(user.email)).body.data;

    const res = await request(app).post(`${api}/auth/refresh-token`).send({ refreshToken });

    expect(res.status).toBe(200);
    expect(res.body.data.refreshToken).toEqual(expect.any(String));
    const me = await request(app)
      .get(`${api}/auth/me`)
      .set('Authorization', `Bearer ${res.body.data.accessToken}`);
    expect(me.status).toBe(200);
  });

  test('returns 422 without a refresh token', async () => {
    const res = await request(app).post(`${api}/auth/refresh-token`).send({});

    expectError(res, 422);
  });

  test('rejects a garbage token', async () => {
    const res = await request(app)
      .post(`${api}/auth/refresh-token`)
      .send({ refreshToken: 'not-a-jwt' });

    expectError(res, 401);
  });

  test('rejects an access token', async () => {
    const user = await createUser();
    const { accessToken } = (await login(user.email)).body.data;

    const res = await request(app)
      .post(`${api}/auth/refresh-token`)
      .send({ refreshToken: accessToken });

    expectError(res, 401);
  });

  test('rejects a validly signed token that is not stored for the user', async () => {
    const user = await createUser();
    const refreshToken = jwt.sign(
      { userId: user._id.toString(), type: 'refresh' },
      config.jwt.refreshSecret,
      { expiresIn: '7d' }
    );

    const res = await request(app).post(`${api}/auth/refresh-token`).send({ refreshToken });

    expectError(res, 401);
  });

  test('rejects a deactivated user', async () => {
    const user = await createUser();
    const { refreshToken } = (await login(user.email)).body.data;
    await User.updateOne({ _id: user._id }, { isActive: false });

    const res = await request(app).post(`${api}/auth/refresh-token`).send({ refreshToken });

    expectError(res, 401);
  });

  // Regression: without a jti, a rotation in the same second re-issued the identical token.
  test('a rotated refresh token cannot be reused', async () => {
    freezeTime();
    const user = await createUser();
    const { refreshToken } = (await login(user.email)).body.data;

    const rotated = await request(app).post(`${api}/auth/refresh-token`).send({ refreshToken });
    expect(rotated.status).toBe(200);

    const reuse = await request(app).post(`${api}/auth/refresh-token`).send({ refreshToken });
    expectError(reuse, 401);
  });
});

// =====================================================================
// GET /auth/me
// =====================================================================
describe('GET /auth/me', () => {
  test('returns the current user', async () => {
    const user = await createUser();

    const res = await request(app).get(`${api}/auth/me`).set(authHeader(user));

    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({
      _id: user._id.toString(),
      email: user.email,
      fullName: `${user.firstName} ${user.lastName}`,
    });
    expect(res.body.data.user.password).toBeUndefined();
  });

  test('returns 401 without a token', async () => {
    expectError(await request(app).get(`${api}/auth/me`), 401);
  });

  test('returns 401 for a non-Bearer header', async () => {
    const user = await createUser();
    const token = authHeader(user).Authorization.replace('Bearer ', '');

    const res = await request(app).get(`${api}/auth/me`).set('Authorization', `Token ${token}`);

    expectError(res, 401);
  });

  test('returns 401 for a token signed with another secret', async () => {
    const user = await createUser();
    const forged = jwt.sign({ userId: user._id.toString() }, 'some-other-secret');

    const res = await request(app).get(`${api}/auth/me`).set('Authorization', `Bearer ${forged}`);

    expectError(res, 401);
  });

  test('returns 401 for an expired token', async () => {
    const user = await createUser();
    const expired = signAccess(user, { exp: Math.floor(Date.now() / 1000) - 10 });

    const res = await request(app).get(`${api}/auth/me`).set('Authorization', `Bearer ${expired}`);

    expectError(res, 401);
  });

  test('returns 401 when the user no longer exists', async () => {
    const user = await createUser();
    const header = authHeader(user);
    await User.deleteOne({ _id: user._id });

    expectError(await request(app).get(`${api}/auth/me`).set(header), 401);
  });

  test('returns 401 for a deactivated user', async () => {
    const user = await createUser({ isActive: false });

    expectError(await request(app).get(`${api}/auth/me`).set(authHeader(user)), 401);
  });

  test('rejects a refresh token used as an access token', async () => {
    const user = await createUser();
    const { refreshToken } = (await login(user.email)).body.data;

    const res = await request(app)
      .get(`${api}/auth/me`)
      .set('Authorization', `Bearer ${refreshToken}`);

    expectError(res, 401);
  });

  // Regression: user JSON used to include the stored refresh tokens.
  test('does not expose refresh tokens', async () => {
    const user = await createUser();
    await login(user.email);

    const res = await request(app).get(`${api}/auth/me`).set(authHeader(user));

    expect(res.status).toBe(200);
    expect(res.body.data.user.refreshTokens).toBeUndefined();
  });
});

// =====================================================================
// PATCH /auth/me
// =====================================================================
describe('PATCH /auth/me', () => {
  test('updates allowed profile fields', async () => {
    const user = await createUser();

    const res = await request(app)
      .patch(`${api}/auth/me`)
      .set(authHeader(user))
      .send({
        firstName: 'Ram Kumar',
        dateOfBirth: '1995-05-15',
        gender: 'male',
        preferredLanguage: 'en',
      });

    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({
      firstName: 'Ram Kumar',
      gender: 'male',
      preferredLanguage: 'en',
      dateOfBirth: '1995-05-15T00:00:00.000Z',
    });
  });

  test('ignores fields outside the profile (role, email, isActive)', async () => {
    const user = await createUser();

    const res = await request(app)
      .patch(`${api}/auth/me`)
      .set(authHeader(user))
      .send({ firstName: 'Hari', role: 'admin', email: 'hacker@example.com', isActive: false });

    expect(res.status).toBe(200);
    const stored = await User.findById(user._id);
    expect(stored).toMatchObject({ firstName: 'Hari', role: 'customer', email: user.email, isActive: true });
  });

  test('returns 422 for an invalid value', async () => {
    const user = await createUser();

    const res = await request(app)
      .patch(`${api}/auth/me`)
      .set(authHeader(user))
      .send({ gender: 'robot' });

    expectError(res, 422);
  });

  test('returns 401 without a token', async () => {
    expectError(await request(app).patch(`${api}/auth/me`).send({ firstName: 'Hari' }), 401);
  });
});

// =====================================================================
// PATCH /auth/change-password
// =====================================================================
describe('PATCH /auth/change-password', () => {
  const NEW_PASSWORD = 'NewPassword456';
  const changePassword = (user, body) =>
    request(app).patch(`${api}/auth/change-password`).set(authHeader(user)).send(body);

  test('changes the password and invalidates every session', async () => {
    const user = await createUser();
    const { refreshToken } = (await login(user.email)).body.data;
    // An access token issued before the change (protect compares iat in whole seconds).
    const oldAccessToken = signAccess(user, { iat: Math.floor(Date.now() / 1000) - 5 });

    const res = await changePassword(user, {
      currentPassword: DEFAULT_PASSWORD,
      newPassword: NEW_PASSWORD,
      confirmNewPassword: NEW_PASSWORD,
    });

    expect(res.status).toBe(200);
    expectError(await request(app).post(`${api}/auth/refresh-token`).send({ refreshToken }), 401);
    expectError(
      await request(app).get(`${api}/auth/me`).set('Authorization', `Bearer ${oldAccessToken}`),
      401
    );
    expectError(await login(user.email), 401);
    expect((await login(user.email, NEW_PASSWORD)).status).toBe(200);
  });

  test('returns 401 when the current password is wrong', async () => {
    const user = await createUser();

    const res = await changePassword(user, {
      currentPassword: 'WrongPassword1',
      newPassword: NEW_PASSWORD,
      confirmNewPassword: NEW_PASSWORD,
    });

    expectError(res, 401);
  });

  test('returns 400 when the new password equals the current one', async () => {
    const user = await createUser();

    const res = await changePassword(user, {
      currentPassword: DEFAULT_PASSWORD,
      newPassword: DEFAULT_PASSWORD,
      confirmNewPassword: DEFAULT_PASSWORD,
    });

    expectError(res, 400);
  });

  test('returns 422 when the confirmation does not match', async () => {
    const user = await createUser();

    const res = await changePassword(user, {
      currentPassword: DEFAULT_PASSWORD,
      newPassword: NEW_PASSWORD,
      confirmNewPassword: 'Mismatch789',
    });

    expectError(res, 422);
  });
});

// =====================================================================
// POST /auth/logout and /auth/logout-all
// =====================================================================
describe('POST /auth/logout', () => {
  test('invalidates the given refresh token', async () => {
    const user = await createUser();
    const { accessToken, refreshToken } = (await login(user.email)).body.data;

    const res = await request(app)
      .post(`${api}/auth/logout`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ refreshToken });

    expect(res.status).toBe(200);
    expectError(await request(app).post(`${api}/auth/refresh-token`).send({ refreshToken }), 401);
  });

  test('succeeds without a refresh token', async () => {
    const user = await createUser();

    const res = await request(app).post(`${api}/auth/logout`).set(authHeader(user)).send({});

    expect(res.status).toBe(200);
  });

  test('returns 401 without a token', async () => {
    expectError(await request(app).post(`${api}/auth/logout`).send({}), 401);
  });
});

describe('POST /auth/logout-all', () => {
  test('invalidates every refresh token of the user', async () => {
    const user = await createUser();
    const first = (await login(user.email)).body.data.refreshToken;
    const second = (await login(user.phone)).body.data.refreshToken;

    const res = await request(app).post(`${api}/auth/logout-all`).set(authHeader(user));

    expect(res.status).toBe(200);
    expect(await UserRepository.getSessions(user._id)).toHaveLength(0);
    for (const refreshToken of [first, second]) {
      expectError(await request(app).post(`${api}/auth/refresh-token`).send({ refreshToken }), 401);
    }
  });

  test('returns 401 without a token', async () => {
    expectError(await request(app).post(`${api}/auth/logout-all`), 401);
  });
});

// =====================================================================
// Sessions
// =====================================================================
describe('sessions', () => {
  test('keeps at most MAX_SESSIONS_PER_USER sessions, dropping the oldest', async () => {
    const user = await createUser();
    const tokens = [];
    for (let i = 0; i < config.auth.maxSessionsPerUser + 1; i += 1) {
      tokens.push((await login(user.email)).body.data.refreshToken);
    }

    expect(await UserRepository.getSessions(user._id)).toHaveLength(config.auth.maxSessionsPerUser);
    const refresh = (refreshToken) =>
      request(app).post(`${api}/auth/refresh-token`).send({ refreshToken });
    expectError(await refresh(tokens[0]), 401);
    expect((await refresh(tokens[tokens.length - 1])).status).toBe(200);
  });

  test('two parallel refreshes with the same token: exactly one succeeds', async () => {
    const user = await createUser();
    const { refreshToken } = (await login(user.email)).body.data;

    const results = await Promise.all(
      [1, 2].map(() => request(app).post(`${api}/auth/refresh-token`).send({ refreshToken }))
    );

    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(await UserRepository.getSessions(user._id)).toHaveLength(1);
  });

  test('a refresh token signed with the access secret is rejected', async () => {
    const user = await createUser();
    const forged = jwt.sign({ userId: user._id.toString(), type: 'refresh' }, config.jwt.secret);

    const res = await request(app).post(`${api}/auth/refresh-token`).send({ refreshToken: forged });

    expectError(res, 401);
  });
});

// =====================================================================
// optionalAuth (not mounted on a route yet)
// =====================================================================
describe('optionalAuth', () => {
  const probe = express();
  probe.get('/probe', optionalAuth, (req, res) => res.json({ userId: req.user ? req.user._id : null }));

  test('attaches the user for a valid access token', async () => {
    const user = await createUser();

    const res = await request(probe).get('/probe').set(authHeader(user));

    expect(res.body.userId).toBe(user._id.toString());
  });

  test('ignores a refresh token', async () => {
    const user = await createUser();
    const { refreshToken } = (await login(user.email)).body.data;

    const res = await request(probe).get('/probe').set('Authorization', `Bearer ${refreshToken}`);

    expect(res.body.userId).toBeNull();
  });

  test('continues anonymously without a token', async () => {
    const res = await request(probe).get('/probe');

    expect(res.body.userId).toBeNull();
  });
});
