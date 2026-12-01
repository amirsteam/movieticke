const request = require('supertest');
const createApp = require('../../src/app');
const User = require('../../src/models/User.model');
const AuditLog = require('../../src/models/AuditLog.model');
const UserRepository = require('../../src/repositories/UserRepository');
const { DEFAULT_PASSWORD, createUser, authHeader, expectError } = require('../helpers');

/**
 * /api/v1/admin (Milestone 2, scope items 4, 5 and 9)
 */

const app = createApp();
const api = '/api/v1/admin';

const login = (emailOrPhone, password = DEFAULT_PASSWORD) =>
  request(app).post('/api/v1/auth/login').send({ emailOrPhone, password });

let admin;
beforeEach(async () => {
  admin = await createUser({ role: 'admin' });
});

const as = (user = admin) => ({
  get: (path) => request(app).get(`${api}${path}`).set(authHeader(user)),
  post: (path, body) => request(app).post(`${api}${path}`).set(authHeader(user)).send(body),
  patch: (path, body) => request(app).patch(`${api}${path}`).set(authHeader(user)).send(body),
});
const ids = (users) => users.map((u) => u._id).sort();

describe('access control', () => {
  test('returns 401 without a token', async () => {
    expectError(await request(app).get(`${api}/dashboard`), 401);
  });

  test.each(['customer', 'cinema_manager'])('returns 403 for a %s', async (role) => {
    const user = await createUser({ role });

    expectError(await as(user).get('/dashboard'), 403);
  });

  test('responses are never cached', async () => {
    const res = await as().get('/dashboard');

    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('GET /dashboard', () => {
  test('counts users per role; a missing isActive counts as active', async () => {
    await createUser();
    await createUser({ isActive: false });
    await User.collection.insertOne({
      firstName: 'Raw', lastName: 'Doc', email: 'raw@example.com', phone: '9800000999', role: 'customer', password: 'x',
    });

    const res = await as().get('/dashboard');

    expect(res.status).toBe(200);
    const customers = res.body.data.statistics.find((s) => s._id === 'customer');
    expect(customers).toMatchObject({ count: 3, active: 2 });
  });
});

describe('GET /users', () => {
  test('lists users of any status with pagination', async () => {
    await createUser();
    await createUser({ isActive: false });

    const res = await as().get('/users?page=1&limit=2');

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.pagination).toMatchObject({
      page: 1, limit: 2, total: 3, totalPages: 2, hasNextPage: true, hasPrevPage: false,
    });
  });

  test('filters by role', async () => {
    await createUser();
    const manager = await createUser({ role: 'cinema_manager' });

    const res = await as().get('/users?role=cinema_manager');

    expect(ids(res.body.data)).toEqual([manager._id.toString()]);
  });

  test('filters by isActive (regression: inactive users were invisible)', async () => {
    const active = await createUser();
    const inactive = await createUser({ isActive: false });

    const onlyInactive = await as().get('/users?isActive=false');
    const onlyActive = await as().get('/users?isActive=true&role=customer');

    expect(ids(onlyInactive.body.data)).toEqual([inactive._id.toString()]);
    expect(ids(onlyActive.body.data)).toEqual([active._id.toString()]);
  });

  test('total matches the returned users (regression: count ignored soft delete)', async () => {
    await createUser();
    await createUser({ isActive: false });

    const res = await as().get('/users?limit=50');

    expect(res.body.pagination.total).toBe(res.body.data.length);
  });

  test.each([['page=-1'], ['page=0'], ['limit=0'], ['limit=101'], ['role=superuser'], ['isActive=maybe']])(
    'rejects %s with 422',
    async (query) => {
      expectError(await as().get(`/users?${query}`), 422);
    }
  );

  test('query operators in the URL are never applied', async () => {
    await createUser({ role: 'customer' });

    const res = await as().get('/users?role[$ne]=customer');

    expect(res.status).toBe(200);
    expect(res.body.data.map((u) => u.role)).toContain('customer');
  });
});

describe('GET /users/search', () => {
  test('finds users by name or email, including inactive ones (regression: route order)', async () => {
    const sita = await createUser({ firstName: 'Sita' });
    const sitaInactive = await createUser({ firstName: 'Sitaram', isActive: false });
    await createUser({ firstName: 'Gita' });

    const res = await as().get('/users/search?q=sita');

    expect(res.status).toBe(200);
    expect(ids(res.body.data.users)).toEqual(ids([sita, sitaInactive]).map(String));
  });

  test('matches regex characters literally', async () => {
    const odd = await createUser({ lastName: 'O(Neil)' });

    const res = await as().get(`/users/search?q=${encodeURIComponent('(Neil)')}`);
    const none = await as().get('/users/search?q=.*');

    expect(ids(res.body.data.users)).toEqual([odd._id.toString()]);
    expect(none.body.data.users).toEqual([]);
  });

  test('requires q', async () => {
    expectError(await as().get('/users/search'), 422);
  });
});

describe('GET /users/:id', () => {
  test('returns a user without secrets', async () => {
    const user = await createUser();
    await login(user.email);

    const res = await as().get(`/users/${user._id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.user.email).toBe(user.email);
    expect(res.body.data.user.refreshTokens).toBeUndefined();
    expect(res.body.data.user.password).toBeUndefined();
  });

  test('returns an inactive user (regression)', async () => {
    const user = await createUser({ isActive: false });

    expect((await as().get(`/users/${user._id}`)).status).toBe(200);
  });

  test('returns 404 for an unknown id and 422 for a malformed one', async () => {
    expectError(await as().get('/users/64b000000000000000000000'), 404);
    expectError(await as().get('/users/not-an-id'), 422);
  });
});

describe('POST /users', () => {
  const staff = (overrides = {}) => ({
    firstName: 'Hari',
    lastName: 'Manager',
    email: 'hari.manager@example.com',
    phone: '9811111111',
    password: 'Password123',
    role: 'cinema_manager',
    ...overrides,
  });

  test.each(['cinema_manager', 'admin'])('creates a %s who can log in, and audits it', async (role) => {
    const res = await as().post('/users', staff({ role }));

    expect(res.status).toBe(201);
    expect(res.body.data.user).toMatchObject({ role, email: 'hari.manager@example.com' });
    expect(res.body.data.user.password).toBeUndefined();
    expect((await login('hari.manager@example.com', 'Password123')).status).toBe(200);
    const [log] = await AuditLog.find({ action: 'user.create' }).lean();
    expect(log).toMatchObject({ actor: admin._id, target: expect.anything(), changes: { role } });
  });

  test('rejects role customer and invalid input with 422', async () => {
    expectError(await as().post('/users', staff({ role: 'customer' })), 422);
    expectError(await as().post('/users', staff({ phone: '123' })), 422);
  });

  test('rejects a taken email with 409', async () => {
    const existing = await createUser();

    expectError(await as().post('/users', staff({ email: existing.email })), 409);
  });
});

describe('PATCH /users/:id/role', () => {
  test('changes the role and records from/to', async () => {
    const user = await createUser();

    const res = await as().patch(`/users/${user._id}/role`, { role: 'cinema_manager' });

    expect(res.status).toBe(200);
    expect(res.body.data.user.role).toBe('cinema_manager');
    const log = await AuditLog.findOne({ action: 'user.role_change' }).lean();
    expect(log.changes).toEqual({ role: { from: 'customer', to: 'cinema_manager' } });
  });

  test('an admin cannot change their own role', async () => {
    await createUser({ role: 'admin' });

    expectError(await as().patch(`/users/${admin._id}/role`, { role: 'customer' }), 400);
  });

  test('two admins demoting each other at once leave at least one active admin', async () => {
    const other = await createUser({ role: 'admin' });

    await Promise.all([
      as(admin).patch(`/users/${other._id}/role`, { role: 'customer' }),
      as(other).patch(`/users/${admin._id}/role`, { role: 'customer' }),
    ]);

    expect(await UserRepository.countActiveAdmins()).toBeGreaterThanOrEqual(1);
  });

  test('rejects an invalid role and an unknown user', async () => {
    const user = await createUser();

    expectError(await as().patch(`/users/${user._id}/role`, { role: 'root' }), 422);
    expectError(await as().patch('/users/64b000000000000000000000/role', { role: 'admin' }), 404);
  });
});

describe('PATCH /users/:id/deactivate', () => {
  test('deactivates, ends sessions, blocks access, and audits', async () => {
    const user = await createUser();
    const { refreshToken } = (await login(user.email)).body.data;

    const res = await as().patch(`/users/${user._id}/deactivate`);

    expect(res.status).toBe(200);
    expect(res.body.data.user.isActive).toBe(false);
    expect(await UserRepository.getSessions(user._id)).toHaveLength(0);
    expectError(await login(user.email), 401);
    expectError(await request(app).get('/api/v1/auth/me').set(authHeader(user)), 401);
    expectError(await request(app).post('/api/v1/auth/refresh-token').send({ refreshToken }), 401);
    expect(await AuditLog.countDocuments({ action: 'user.deactivate', target: user._id })).toBe(1);
  });

  test('is idempotent', async () => {
    const user = await createUser({ isActive: false });

    expect((await as().patch(`/users/${user._id}/deactivate`)).status).toBe(200);
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  test('an admin cannot deactivate themselves', async () => {
    await createUser({ role: 'admin' });

    expectError(await as().patch(`/users/${admin._id}/deactivate`), 400);
  });

  test('another admin can be deactivated while one remains', async () => {
    const other = await createUser({ role: 'admin' });

    expect((await as().patch(`/users/${other._id}/deactivate`)).status).toBe(200);
    expect(await UserRepository.countActiveAdmins()).toBe(1);
  });

  test('two admins deactivating each other at once leave at least one active admin', async () => {
    const other = await createUser({ role: 'admin' });

    await Promise.all([
      as(admin).patch(`/users/${other._id}/deactivate`),
      as(other).patch(`/users/${admin._id}/deactivate`),
    ]);

    expect(await UserRepository.countActiveAdmins()).toBeGreaterThanOrEqual(1);
  });
});

describe('PATCH /users/:id/activate', () => {
  test('reactivates an inactive user, who can log in again (regression)', async () => {
    const user = await createUser({ isActive: false });

    const res = await as().patch(`/users/${user._id}/activate`);

    expect(res.status).toBe(200);
    expect(res.body.data.user.isActive).toBe(true);
    expect((await login(user.email)).status).toBe(200);
    expect(await AuditLog.countDocuments({ action: 'user.activate' })).toBe(1);
  });

  test('unlocks a locked user', async () => {
    const user = await createUser({ loginAttempts: 5, lockUntil: new Date(Date.now() + 3600000) });

    expect((await as().patch(`/users/${user._id}/activate`)).status).toBe(200);
    expect((await login(user.email)).status).toBe(200);
  });
});

describe('last-admin guard (service level)', () => {
  // Through the API the acting admin always remains, so the guard only matters for races
  // (tested above) and for callers that are not themselves an active admin, like a script.
  const AdminUserService = require('../../src/services/AdminUserService');
  const { Types } = require('mongoose');
  const systemContext = { actor: { _id: new Types.ObjectId(), role: 'system' } };

  test('refuses to deactivate the last active admin', async () => {
    await expect(AdminUserService.deactivate(systemContext, admin._id)).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(await UserRepository.countActiveAdmins()).toBe(1);
  });

  test('refuses to demote the last active admin', async () => {
    await expect(
      AdminUserService.changeRole(systemContext, admin._id, 'cinema_manager')
    ).rejects.toMatchObject({ statusCode: 409 });
    expect((await User.findById(admin._id)).role).toBe('admin');
  });

  test('an inactive admin does not count', async () => {
    await createUser({ role: 'admin', isActive: false });

    await expect(AdminUserService.deactivate(systemContext, admin._id)).rejects.toMatchObject({
      statusCode: 409,
    });
  });
});

describe('GET /audit-logs', () => {
  test('lists entries newest first with the actor, filtered by action', async () => {
    const user = await createUser();
    await as().patch(`/users/${user._id}/deactivate`);
    await as().patch(`/users/${user._id}/activate`);

    const all = await as().get('/audit-logs');
    const onlyActivate = await as().get('/audit-logs?action=user.activate');

    expect(all.status).toBe(200);
    expect(all.body.data.map((l) => l.action)).toEqual(['user.activate', 'user.deactivate']);
    expect(all.body.data[0].actor).toMatchObject({ _id: admin._id.toString(), email: admin.email });
    expect(all.body.data[0].ip).toEqual(expect.any(String));
    expect(onlyActivate.body.data).toHaveLength(1);
  });

  test('rejects an unknown action', async () => {
    expectError(await as().get('/audit-logs?action=user.delete'), 422);
  });
});
