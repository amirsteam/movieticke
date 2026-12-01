const request = require('supertest');
const jwt = require('jsonwebtoken');
const createApp = require('../../src/app');
const config = require('../../src/config');
const User = require('../../src/models/User.model');
const {
  DEFAULT_PASSWORD,
  createUser,
  authHeader,
  registerPayload,
  expectError,
  resetAuthRateLimit,
} = require('../helpers');

/**
 * Integration tests for /api/v1/auth and /api/v1/admin, ported from the flows in docs/AUTH_API.md.
 *
 * Tests marked `test.failing` describe the CORRECT behaviour for a known defect.
 * They pass while the bug exists; once the named milestone fixes it, Jest reports
 * them as failing, and the fix should change them to plain `test`.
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

beforeEach(async () => {
  await resetAuthRateLimit();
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
    expect(stored.refreshTokens).toHaveLength(1);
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

  // Milestone 1, scope item 8: the User model's email regex rejects plus addressing.
  test.failing('accepts an email with plus addressing', async () => {
    const res = await request(app)
      .post(`${api}/auth/register`)
      .send(registerPayload({ email: 'ram+movies@example.com' }));

    expect(res.status).toBe(201);
  });

  // Milestone 1, scope item 8: the User model's email regex rejects TLDs longer than 3 letters.
  test.failing('accepts an email with a long TLD', async () => {
    const res = await request(app)
      .post(`${api}/auth/register`)
      .send(registerPayload({ email: 'sita@example.info' }));

    expect(res.status).toBe(201);
  });

  // Milestone 2, scope item 2: refresh tokens must be stored hashed, not raw.
  test.failing('does not store the raw refresh token', async () => {
    const payload = registerPayload();
    const res = await request(app).post(`${api}/auth/register`).send(payload);

    const stored = await User.findOne({ email: payload.email });
    expect(stored.refreshTokens.map((t) => t.token)).not.toContain(res.body.data.refreshToken);
  });

  // Milestone 2, scope item 2: the stored expiry is parsed as days from JWT_REFRESH_EXPIRY,
  // so '12h' is stored as 12 days. It should come from the token's own exp claim.
  test.failing('stores the refresh-token expiry from the token exp claim', async () => {
    const original = config.jwt.refreshTokenExpiry;
    config.jwt.refreshTokenExpiry = '12h';
    try {
      const payload = registerPayload();
      const res = await request(app).post(`${api}/auth/register`).send(payload);

      const { exp } = jwt.decode(res.body.data.refreshToken);
      const stored = await User.findOne({ email: payload.email });
      const storedExpiry = stored.refreshTokens[0].expiresAt.getTime();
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
    expect(stored.refreshTokens).toHaveLength(1);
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
    await resetAuthRateLimit();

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

  // Milestone 2, scope item 6: body-parser errors become 500 outside development.
  test.failing('returns 400 for a malformed JSON body', async () => {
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
    const refreshToken = jwt.sign({ userId: user._id.toString() }, config.jwt.secret, {
      expiresIn: '7d',
    });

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

  // Milestone 2, scope item 2: tokens carry only { userId, iat, exp }, so a rotation within the
  // same second re-issues the identical token and the "old" one keeps working. Tokens need a
  // unique id (jti) so that rotation really invalidates the previous refresh token.
  test.failing('a rotated refresh token cannot be reused', async () => {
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
    const expired = jwt.sign(
      { userId: user._id.toString(), exp: Math.floor(Date.now() / 1000) - 10 },
      config.jwt.secret
    );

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

  // Milestone 2, scope item 1: access and refresh tokens are indistinguishable, so a
  // refresh token is accepted by protect. Tokens need a `type` claim.
  test.failing('rejects a refresh token used as an access token', async () => {
    const user = await createUser();
    const { refreshToken } = (await login(user.email)).body.data;

    const res = await request(app)
      .get(`${api}/auth/me`)
      .set('Authorization', `Bearer ${refreshToken}`);

    expectError(res, 401);
  });

  // Milestone 2, scope item 2: user JSON includes refreshTokens[], so login, /me and the
  // admin user routes hand out live refresh tokens. Hide them from serialized users.
  test.failing('does not expose refresh tokens', async () => {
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
    const oldAccessToken = jwt.sign(
      { userId: user._id.toString(), iat: Math.floor(Date.now() / 1000) - 5 },
      config.jwt.secret,
      { expiresIn: config.jwt.accessTokenExpiry }
    );

    const res = await changePassword(user, {
      currentPassword: DEFAULT_PASSWORD,
      newPassword: NEW_PASSWORD,
      confirmNewPassword: NEW_PASSWORD,
    });

    expect(res.status).toBe(200);
    // Check the old session before logging in again: a login in the same second as the first
    // one re-issues a byte-identical refresh token (no jti yet, Milestone 2 scope item 2).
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
    expect((await User.findById(user._id)).refreshTokens).toHaveLength(0);
    for (const refreshToken of [first, second]) {
      expectError(await request(app).post(`${api}/auth/refresh-token`).send({ refreshToken }), 401);
    }
  });

  test('returns 401 without a token', async () => {
    expectError(await request(app).post(`${api}/auth/logout-all`), 401);
  });
});

// =====================================================================
// Password reset (placeholder endpoints)
// =====================================================================
describe('POST /auth/forgot-password', () => {
  // Milestone 2, scope item 7: the endpoint is a placeholder that throws (500). It must
  // answer 200 with the same body whether or not the email is registered.
  test.failing('answers the same way for known and unknown emails', async () => {
    const user = await createUser();

    const known = await request(app).post(`${api}/auth/forgot-password`).send({ email: user.email });
    const unknown = await request(app)
      .post(`${api}/auth/forgot-password`)
      .send({ email: 'nobody@example.com' });

    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(unknown.body).toEqual(known.body);
  });
});

// =====================================================================
// /admin
// =====================================================================
describe('admin routes', () => {
  let admin;

  beforeEach(async () => {
    admin = await createUser({ role: 'admin' });
  });

  const get = (path, user = admin) => request(app).get(`${api}/admin${path}`).set(authHeader(user));
  const patch = (path, user = admin) =>
    request(app).patch(`${api}/admin${path}`).set(authHeader(user));

  describe('access control', () => {
    test('returns 401 without a token', async () => {
      expectError(await request(app).get(`${api}/admin/dashboard`), 401);
    });

    test.each(['customer', 'cinema_manager'])('returns 403 for a %s', async (role) => {
      const user = await createUser({ role });

      expectError(await get('/dashboard', user), 403);
    });
  });

  test('GET /dashboard returns user statistics by role', async () => {
    await createUser();
    await createUser({ isActive: false });

    const res = await get('/dashboard');

    expect(res.status).toBe(200);
    const customers = res.body.data.statistics.find((s) => s._id === 'customer');
    expect(customers).toMatchObject({ count: 2, active: 1 });
  });

  describe('GET /users', () => {
    test('lists users with pagination metadata', async () => {
      await createUser();
      await createUser();

      const res = await get('/users?page=1&limit=2');

      expect(res.status).toBe(200);
      expect(res.body.data.data).toHaveLength(2);
      expect(res.body.data.pagination).toMatchObject({
        page: 1,
        limit: 2,
        total: 3,
        totalPages: 2,
        hasNextPage: true,
        hasPrevPage: false,
      });
    });

    test('filters by role', async () => {
      await createUser();
      const manager = await createUser({ role: 'cinema_manager' });

      const res = await get('/users?role=cinema_manager');

      expect(res.status).toBe(200);
      expect(res.body.data.data.map((u) => u._id)).toEqual([manager._id.toString()]);
    });

    // Milestone 2, scope item 4: the soft-delete find hook hides inactive users.
    test.failing('filters inactive users with isActive=false', async () => {
      await createUser();
      const inactive = await createUser({ isActive: false });

      const res = await get('/users?isActive=false');

      expect(res.status).toBe(200);
      expect(res.body.data.data.map((u) => u._id)).toEqual([inactive._id.toString()]);
    });

    // Milestone 2, scope item 4: paginate counts with countDocuments, which skips the
    // soft-delete hook, so `total` includes users that `data` leaves out.
    test.failing('reports a total consistent with the returned users', async () => {
      await createUser();
      await createUser({ isActive: false });

      const res = await get('/users?limit=50');

      expect(res.status).toBe(200);
      expect(res.body.data.pagination.total).toBe(res.body.data.data.length);
    });
  });

  describe('GET /users/:id', () => {
    test('returns the user', async () => {
      const user = await createUser();

      const res = await get(`/users/${user._id}`);

      expect(res.status).toBe(200);
      expect(res.body.data.user.email).toBe(user.email);
    });

    test('returns 404 for an unknown id', async () => {
      expectError(await get('/users/64b000000000000000000000'), 404);
    });

    test('rejects a malformed id as a client error', async () => {
      const res = await get('/users/not-an-id');

      // 400 today (CastError); Milestone 2 adds Joi id validation, which may answer 422.
      expect([400, 422]).toContain(res.status);
    });

    // Milestone 2, scope item 4: the soft-delete find hook hides inactive users from admins.
    test.failing('returns an inactive user', async () => {
      const user = await createUser({ isActive: false });

      const res = await get(`/users/${user._id}`);

      expect(res.status).toBe(200);
    });
  });

  describe('PATCH /users/:id/deactivate and /activate', () => {
    test('deactivating a user blocks their login and token', async () => {
      const user = await createUser();

      const res = await patch(`/users/${user._id}/deactivate`);

      expect(res.status).toBe(200);
      expect(res.body.data.user.isActive).toBe(false);
      expectError(await login(user.email), 401);
      expectError(await request(app).get(`${api}/auth/me`).set(authHeader(user)), 401);
    });

    // Milestone 2, scope item 4: activateAccount goes through the soft-delete find hook,
    // so it cannot find the inactive user and answers 404.
    test.failing('activating an inactive user restores their access', async () => {
      const user = await createUser({ isActive: false });

      const res = await patch(`/users/${user._id}/activate`);

      expect(res.status).toBe(200);
      expect(res.body.data.user.isActive).toBe(true);
      expect((await login(user.email)).status).toBe(200);
    });
  });

  describe('GET /users/search', () => {
    // Milestone 2, scope item 5: /users/:id is registered first and captures "search".
    test.failing('finds users by name or email', async () => {
      const sita = await createUser({ firstName: 'Sita' });
      await createUser({ firstName: 'Gita' });

      const res = await get('/users/search?q=sita');

      expect(res.status).toBe(200);
      expect(res.body.data.users.map((u) => u._id)).toEqual([sita._id.toString()]);
    });

    // Milestone 2, scope item 5: the query is passed to new RegExp() unescaped.
    test.failing('treats regex characters in the query literally', async () => {
      const res = await get('/users/search?q=(');

      expect(res.status).toBe(200);
      expect(res.body.data.users).toEqual([]);
    });
  });
});
