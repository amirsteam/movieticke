const request = require('supertest');
const createApp = require('../../src/app');
const Cinema = require('../../src/models/Cinema.model');
const AuditLog = require('../../src/models/AuditLog.model');
const {
  createUser,
  createCinema,
  createHall,
  createShow,
  authHeader,
  expectError,
} = require('../helpers');

/** /api/v1/cinemas (Milestone 4) */

const app = createApp();
const api = '/api/v1/cinemas';

// Kathmandu valley landmarks [lng, lat]
const THAMEL = [85.3123, 27.7154];
const PATAN = [85.3249, 27.6727]; // ~5 km south of Thamel
const BHAKTAPUR = [85.4298, 27.6710]; // ~13 km east
const POKHARA = [83.9856, 28.2096]; // ~140 km west

const names = (res) => res.body.data.map((c) => c.name);

let admin;
let manager;
let customer;
beforeEach(async () => {
  admin = await createUser({ role: 'admin' });
  manager = await createUser({ role: 'cinema_manager' });
  customer = await createUser();
});

const as = (user) => ({
  get: (path) => request(app).get(`${api}${path}`).set(authHeader(user)),
  post: (path, body) => request(app).post(`${api}${path}`).set(authHeader(user)).send(body),
  patch: (path, body) => request(app).patch(`${api}${path}`).set(authHeader(user)).send(body),
  delete: (path) => request(app).delete(`${api}${path}`).set(authHeader(user)),
});

const cinemaBody = (overrides = {}) => ({
  name: 'QFX Civil Mall',
  location: { address: 'Sundhara', city: 'Kathmandu', province: 'Bagmati', coordinates: THAMEL },
  contact: { phone: '01-4444444' },
  facilities: ['parking', 'online_booking'],
  ...overrides,
});

// =====================================================================
// Public reads
// =====================================================================
describe('GET /cinemas', () => {
  test('lists active cinemas by name, paginated, without the manager field', async () => {
    await createCinema({ name: 'B Cinema', manager: manager._id });
    await createCinema({ name: 'A Cinema' });
    await createCinema({ name: 'Closed', isActive: false });

    const res = await request(app).get(`${api}?limit=1`);

    expect(names(res)).toEqual(['A Cinema']);
    expect(res.body.pagination).toMatchObject({ total: 2, totalPages: 2 });
    const second = await request(app).get(`${api}?page=2&limit=1`);
    expect(second.body.data[0].manager).toBeUndefined();
  });

  test('filters by city, province and all listed facilities', async () => {
    await createCinema({ name: 'Ktm Parking', facilities: ['parking', 'atm'], location: { province: 'Bagmati' } });
    await createCinema({ name: 'Ktm Plain', location: { province: 'Bagmati' } });
    await createCinema({ name: 'Pokhara Parking', facilities: ['parking'], location: { city: 'Pokhara', province: 'Gandaki' } });

    expect(names(await request(app).get(`${api}?city=Pokhara`))).toEqual(['Pokhara Parking']);
    expect(names(await request(app).get(`${api}?province=Bagmati`)).sort()).toEqual(['Ktm Parking', 'Ktm Plain']);
    expect(names(await request(app).get(`${api}?facilities=parking`)).sort()).toEqual(['Ktm Parking', 'Pokhara Parking']);
    expect(names(await request(app).get(`${api}?facilities=parking,atm`))).toEqual(['Ktm Parking']);
    expect(names(await request(app).get(`${api}?facilities=parking&facilities=atm`))).toEqual(['Ktm Parking']);
  });

  test('near: nearest first within the radius, with distanceKm', async () => {
    await createCinema({ name: 'Bhaktapur', coordinates: BHAKTAPUR });
    await createCinema({ name: 'Patan', coordinates: PATAN });
    await createCinema({ name: 'Pokhara', coordinates: POKHARA });
    await createCinema({ name: 'No Location' });
    await createCinema({ name: 'Closed Thamel', coordinates: THAMEL, isActive: false });

    const res = await request(app).get(`${api}?near=${THAMEL.join(',')}&radius=20`);

    expect(names(res)).toEqual(['Patan', 'Bhaktapur']);
    expect(res.body.data[0].distanceKm).toBeGreaterThan(4);
    expect(res.body.data[0].distanceKm).toBeLessThan(6);
    expect(res.body.data[0].manager).toBeUndefined();
    expect(res.body.pagination.total).toBe(2);
    expect(names(await request(app).get(`${api}?near=${THAMEL.join(',')}&radius=200`))).toEqual([
      'Patan',
      'Bhaktapur',
      'Pokhara',
    ]);
  });

  test('near combines with other filters and paginates', async () => {
    await createCinema({ name: 'Patan', coordinates: PATAN, facilities: ['parking'] });
    await createCinema({ name: 'Bhaktapur', coordinates: BHAKTAPUR, facilities: ['parking'] });
    await createCinema({ name: 'Thamel', coordinates: THAMEL });

    const res = await request(app).get(`${api}?near=${THAMEL.join(',')}&radius=20&facilities=parking&limit=1&page=2`);

    expect(names(res)).toEqual(['Bhaktapur']);
    expect(res.body.pagination).toMatchObject({ page: 2, total: 2 });
  });

  test('text search over name, address and city', async () => {
    await createCinema({ name: 'Big Movies', location: { address: 'Durbar Marg' } });
    await createCinema({ name: 'Durbar Cinema' });
    await createCinema({ name: 'Other' });

    expect(names(await request(app).get(`${api}?q=durbar`))).toEqual(['Durbar Cinema', 'Big Movies']);
  });

  test.each([
    ['q and near together', 'q=x&near=85.3,27.7'],
    ['a bad point', 'near=85.3'],
    ['an out-of-range point', 'near=200,27.7'],
    ['an unknown facility', 'facilities=parking,pool'],
    ['an unknown city', 'city=Gotham'],
    ['a huge radius', 'near=85.3,27.7&radius=5000'],
  ])('rejects %s with 422', async (_, query) => {
    expectError(await request(app).get(`${api}?${query}`), 422);
  });

  test('includeInactive is admin-only and shows the manager to admins', async () => {
    await createCinema({ name: 'Closed', isActive: false, manager: manager._id });

    expectError(await request(app).get(`${api}?includeInactive=true`), 403);
    const res = await as(admin).get('?includeInactive=true');
    expect(names(res)).toEqual(['Closed']);
    expect(res.body.data[0].manager).toBe(manager._id.toString());
  });
});

describe('GET /cinemas/:idOrSlug', () => {
  test('by id or slug, with active halls (no seats, not under maintenance)', async () => {
    const cinema = await createCinema({ name: 'QFX', slug: 'qfx-kathmandu', manager: manager._id });
    await createHall(cinema._id, { hallNumber: 2, name: 'Second' });
    await createHall(cinema._id, { hallNumber: 1, name: 'First' });
    await createHall(cinema._id, { hallNumber: 3, name: 'Fixing', isMaintenance: true });
    await createHall(cinema._id, { hallNumber: 4, name: 'Gone', isActive: false });

    const byId = await request(app).get(`${api}/${cinema._id}`);
    const bySlug = await request(app).get(`${api}/qfx-kathmandu`);

    expect(byId.status).toBe(200);
    expect(byId.body.data.cinema.halls.map((h) => h.name)).toEqual(['First', 'Second']);
    expect(byId.body.data.cinema.halls[0]).toMatchObject({ hallNumber: 1, capacity: 12 });
    expect(byId.body.data.cinema.halls[0].seatLayout).toBeUndefined(); // seat maps via /layout
    expect(byId.body.data.cinema.manager).toBeUndefined();
    expect(byId.body.data.cinema.fullAddress).toBe('New Road, Kathmandu');
    expect(bySlug.body.data.cinema._id).toBe(cinema._id.toString());
  });

  test('the manager field is visible to admins and to that manager', async () => {
    const cinema = await createCinema({ manager: manager._id });

    expect((await as(admin).get(`/${cinema._id}`)).body.data.cinema.manager).toBe(manager._id.toString());
    expect((await as(manager).get(`/${cinema._id}`)).body.data.cinema.manager).toBe(manager._id.toString());
    expect((await as(customer).get(`/${cinema._id}`)).body.data.cinema.manager).toBeUndefined();
  });

  test('inactive cinemas are 404 except for admins', async () => {
    const cinema = await createCinema({ isActive: false });

    expectError(await request(app).get(`${api}/${cinema._id}`), 404);
    expect((await as(admin).get(`/${cinema._id}`)).status).toBe(200);
  });
});

// =====================================================================
// Admin / manager
// =====================================================================
describe('POST /cinemas', () => {
  test('admin creates a cinema with a name-city slug, GeoJSON point and manager; audited', async () => {
    const res = await as(admin).post('', cinemaBody({ manager: manager._id.toString() }));

    expect(res.status).toBe(201);
    expect(res.body.data.cinema).toMatchObject({
      slug: 'qfx-civil-mall-kathmandu',
      manager: manager._id.toString(),
      location: { coordinates: { type: 'Point', coordinates: THAMEL } },
    });
    expect(await AuditLog.countDocuments({ action: 'cinema.create' })).toBe(1);
  });

  test('de-duplicates slugs', async () => {
    await as(admin).post('', cinemaBody());

    const second = await as(admin).post('', cinemaBody());

    expect(second.body.data.cinema.slug).toBe('qfx-civil-mall-kathmandu-2');
  });

  test('a cinema without coordinates is fine', async () => {
    const res = await as(admin).post('', cinemaBody({ location: { address: 'Lakeside', city: 'Pokhara' } }));

    expect(res.status).toBe(201);
    expect(res.body.data.cinema.location.coordinates).toBeUndefined();
  });

  test('the manager must be an active cinema_manager', async () => {
    const inactiveManager = await createUser({ role: 'cinema_manager', isActive: false });

    for (const id of [customer._id, inactiveManager._id, '64b000000000000000000000']) {
      const res = await as(admin).post('', cinemaBody({ manager: id.toString() }));
      expectError(res, 422);
      expect(res.body.errors[0].field).toBe('manager');
    }
  });

  test('only admins can create', async () => {
    expectError(await as(manager).post('', cinemaBody()), 403);
    expectError(await as(customer).post('', cinemaBody()), 403);
    expectError(await request(app).post(api).send(cinemaBody()), 401);
  });

  test.each([
    ['no address', { location: { city: 'Kathmandu' } }],
    ['an unknown city', { location: { address: 'x', city: 'Gotham' } }],
    ['bad coordinates', { location: { address: 'x', city: 'Kathmandu', coordinates: [85.3] } }],
    ['bad opening hours', { operatingHours: { opens: '9am' } }],
  ])('rejects %s with 422', async (_, overrides) => {
    expectError(await as(admin).post('', cinemaBody(overrides)), 422);
  });
});

describe('PATCH /cinemas/:id', () => {
  test('merges nested objects instead of replacing them', async () => {
    const cinema = await createCinema({ location: { address: 'New Road', landmark: 'Ason' } });

    const res = await as(admin).patch(`/${cinema._id}`, { location: { landmark: 'Indra Chowk' }, contact: { email: 'hi@qfx.com' } });

    expect(res.status).toBe(200);
    expect(res.body.data.cinema.location).toMatchObject({ address: 'New Road', city: 'Kathmandu', landmark: 'Indra Chowk' });
    expect(res.body.data.cinema.contact).toMatchObject({ phone: '01-4000000', email: 'hi@qfx.com' });
  });

  test('sets and removes coordinates', async () => {
    const cinema = await createCinema();

    await as(admin).patch(`/${cinema._id}`, { location: { coordinates: PATAN } });
    const near = await request(app).get(`${api}?near=${PATAN.join(',')}&radius=1`);
    expect(names(near)).toEqual([cinema.name]);

    await as(admin).patch(`/${cinema._id}`, { location: { coordinates: null } });
    const raw = await Cinema.collection.findOne({ _id: cinema._id });
    expect(raw.location.coordinates).toBeUndefined();
  });

  test('keeps the slug on a rename unless regenerateSlug is set', async () => {
    const cinema = await createCinema({ name: 'Old', slug: 'old-kathmandu' });

    const kept = await as(admin).patch(`/${cinema._id}`, { name: 'New Name' });
    const regenerated = await as(admin).patch(`/${cinema._id}`, { regenerateSlug: true });

    expect(kept.body.data.cinema.slug).toBe('old-kathmandu');
    expect(regenerated.body.data.cinema.slug).toBe('new-name-kathmandu');
  });

  test('the assigned manager can update their cinema but not the manager or isFeatured', async () => {
    const cinema = await createCinema({ manager: manager._id });

    expect((await as(manager).patch(`/${cinema._id}`, { description: 'Best in town' })).status).toBe(200);
    expectError(await as(manager).patch(`/${cinema._id}`, { isFeatured: true }), 403);
    expectError(await as(manager).patch(`/${cinema._id}`, { manager: null }), 403);
  });

  test('a manager of cinema A gets 403 on cinema B', async () => {
    await createCinema({ name: 'A', manager: manager._id });
    const cinemaB = await createCinema({ name: 'B' });

    expectError(await as(manager).patch(`/${cinemaB._id}`, { description: 'mine now' }), 403);
  });

  test('customers get 403, unknown cinemas 404, malformed ids 422', async () => {
    const cinema = await createCinema();

    expectError(await as(customer).patch(`/${cinema._id}`, { description: 'x' }), 403);
    expectError(await as(admin).patch('/64b000000000000000000000', { description: 'x' }), 404);
    expectError(await as(manager).patch('/64b000000000000000000000', { description: 'x' }), 404);
    expectError(await as(admin).patch('/nope', { description: 'x' }), 422);
  });

  test('admin can reassign the manager', async () => {
    const other = await createUser({ role: 'cinema_manager' });
    const cinema = await createCinema({ manager: manager._id });

    await as(admin).patch(`/${cinema._id}`, { manager: other._id.toString() });

    expectError(await as(manager).patch(`/${cinema._id}`, { description: 'x' }), 403);
    expect((await as(other).patch(`/${cinema._id}`, { description: 'x' })).status).toBe(200);
  });
});

describe('DELETE /cinemas/:id', () => {
  test('admin soft-deletes; audited; idempotent', async () => {
    const cinema = await createCinema();

    expect((await as(admin).delete(`/${cinema._id}`)).status).toBe(200);
    expect((await as(admin).delete(`/${cinema._id}`)).status).toBe(200);
    expectError(await request(app).get(`${api}/${cinema._id}`), 404);
    expect(await AuditLog.countDocuments({ action: 'cinema.delete' })).toBe(1);
  });

  test('managers cannot delete, even their own cinema', async () => {
    const cinema = await createCinema({ manager: manager._id });

    expectError(await as(manager).delete(`/${cinema._id}`), 403);
  });

  test('refused while the cinema has upcoming shows', async () => {
    const cinema = await createCinema();
    await createShow({ cinema: cinema._id });

    expectError(await as(admin).delete(`/${cinema._id}`), 409);
  });
});
