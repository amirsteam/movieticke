const request = require('supertest');
const createApp = require('../../src/app');
const Hall = require('../../src/models/Hall.model');
const Show = require('../../src/models/Show.model');
const AuditLog = require('../../src/models/AuditLog.model');
const {
  createUser,
  createCinema,
  createHall,
  createShow,
  authHeader,
  expectError,
} = require('../helpers');

/** /api/v1/cinemas/:cinemaId/halls (Milestone 4) */

const app = createApp();
const DAY = 24 * 60 * 60 * 1000;

let admin;
let manager;
let cinema;
beforeEach(async () => {
  admin = await createUser({ role: 'admin' });
  manager = await createUser({ role: 'cinema_manager' });
  cinema = await createCinema({ manager: manager._id });
});

const hallsUrl = (cinemaId = cinema._id) => `/api/v1/cinemas/${cinemaId}/halls`;
const as = (user) => ({
  get: (path, cinemaId) => request(app).get(`${hallsUrl(cinemaId)}${path}`).set(authHeader(user)),
  post: (path, body, cinemaId) => request(app).post(`${hallsUrl(cinemaId)}${path}`).set(authHeader(user)).send(body),
  patch: (path, body, cinemaId) => request(app).patch(`${hallsUrl(cinemaId)}${path}`).set(authHeader(user)).send(body),
  delete: (path, cinemaId) => request(app).delete(`${hallsUrl(cinemaId)}${path}`).set(authHeader(user)),
});

const hallBody = (overrides = {}) => ({
  name: 'Audi 1',
  hallNumber: 1,
  type: '3d',
  basePrice: 400,
  features: ['dolby_atmos'],
  layout: { rows: 5, columns: 8 },
  ...overrides,
});

/** An upcoming show in `hall` with one seat in the given state. */
const showWithSeat = async (hall, status) => {
  const show = await createShow({ hall: hall._id, cinema: cinema._id, seatCount: 2 });
  if (status) {
    await Show.updateOne(
      { _id: show._id },
      { $set: { 'seats.0.status': status, ...(status === 'booked' ? { bookedSeats: 1 } : { lockedSeats: 1 }), availableSeats: 1 } }
    );
  }
  return show;
};

describe('access control (manager scope)', () => {
  test('a manager of cinema A gets 403 on every hall route of cinema B', async () => {
    const cinemaB = await createCinema({ name: 'B' });
    const hallB = await createHall(cinemaB._id);
    const m = as(manager);

    expectError(await m.get('', cinemaB._id), 403);
    expectError(await m.post('', hallBody(), cinemaB._id), 403);
    expectError(await m.get(`/${hallB._id}`, cinemaB._id), 403);
    expectError(await m.get(`/${hallB._id}/layout`, cinemaB._id), 403);
    expectError(await m.patch(`/${hallB._id}`, { name: 'Mine' }, cinemaB._id), 403);
    expectError(await m.patch(`/${hallB._id}/seats`, { seats: [{ seatLabel: 'A1', type: 'vip' }] }, cinemaB._id), 403);
    expectError(await m.patch(`/${hallB._id}/maintenance`, { isMaintenance: true }, cinemaB._id), 403);
    expectError(await m.delete(`/${hallB._id}`, cinemaB._id), 403);
  });

  test("a hall id from another cinema is 404 under the manager's own cinema", async () => {
    const cinemaB = await createCinema({ name: 'B' });
    const hallB = await createHall(cinemaB._id);

    expectError(await as(manager).get(`/${hallB._id}`), 404);
  });

  test('customers get 403, anonymous 401, malformed ids 422', async () => {
    const customer = await createUser();
    const hall = await createHall(cinema._id);

    expectError(await as(customer).get(''), 403);
    expectError(await request(app).get(hallsUrl()), 401);
    expectError(await as(admin).get('', 'nope'), 422);
    expectError(await as(admin).get('/nope'), 422);
    expect((await as(admin).get(`/${hall._id}`)).status).toBe(200);
  });
});

describe('POST /halls', () => {
  test('generates a layout with per-row types and multipliers; capacity = active seats', async () => {
    const res = await as(manager).post('', hallBody({
      layout: {
        rows: 4,
        columns: 6,
        rowTypes: { D: 'vip' },
        typeMultipliers: { vip: 1.5 },
        aisles: ['after-column-3'],
      },
    }));

    expect(res.status).toBe(201);
    const { hall } = res.body.data;
    expect(hall).toMatchObject({ capacity: 24, cinema: cinema._id.toString() });
    expect(hall.seatLayout).toMatchObject({ rows: 4, columns: 6, aisles: ['after-column-3'] });
    expect(hall.seatLayout.seats.find((s) => s.seatLabel === 'D6')).toMatchObject({ type: 'vip', priceMultiplier: 1.5 });
    expect(hall.seatLayout.seats.find((s) => s.seatLabel === 'A1')).toMatchObject({ type: 'regular', priceMultiplier: 1 });
    expect(await AuditLog.countDocuments({ action: 'hall.create', actor: manager._id })).toBe(1);
  });

  test('accepts an explicit seat array (labels default to row + number, gaps allowed)', async () => {
    const res = await as(admin).post('', hallBody({
      layout: undefined,
      seats: [
        { row: 'a', number: 1 },
        { row: 'A', number: 3, type: 'wheelchair' },
        { row: 'B', number: 2, seatLabel: 'B2X', type: 'couple', priceMultiplier: 2 },
        { row: 'B', number: 4, isActive: false },
      ],
    }));

    expect(res.status).toBe(201);
    const { seatLayout, capacity } = res.body.data.hall;
    expect(seatLayout.seats.map((s) => s.seatLabel)).toEqual(['A1', 'A3', 'B2X', 'B4']);
    expect(seatLayout).toMatchObject({ rows: 2, columns: 4 });
    expect(capacity).toBe(3);
  });

  test.each([
    ['duplicate seat labels', { layout: undefined, seats: [{ row: 'A', number: 1 }, { row: 'A', number: 1 }] }],
    ['no active seat', { layout: undefined, seats: [{ row: 'A', number: 1, isActive: false }] }],
    ['both layout and seats', { seats: [{ row: 'A', number: 1 }] }],
    ['neither layout nor seats', { layout: undefined }],
    ['more than 26 rows', { layout: { rows: 27, columns: 5 } }],
    ['an unknown seat type in rowTypes', { layout: { rows: 2, columns: 2, rowTypes: { A: 'sofa' } } }],
  ])('rejects %s with 422', async (_, overrides) => {
    expectError(await as(admin).post('', hallBody(overrides)), 422);
  });

  test('hallNumber is unique per cinema (409), but may repeat across cinemas', async () => {
    await createHall(cinema._id, { hallNumber: 1 });
    const other = await createCinema({ name: 'Other' });

    expectError(await as(admin).post('', hallBody({ hallNumber: 1 })), 409);
    expect((await as(admin).post('', hallBody({ hallNumber: 1 }), other._id)).status).toBe(201);
  });

  test('an inactive hall still holds its number', async () => {
    await createHall(cinema._id, { hallNumber: 7, isActive: false });

    expectError(await as(admin).post('', hallBody({ hallNumber: 7 })), 409);
  });

  test('concurrent creates with the same number: one 201, one 409', async () => {
    const results = await Promise.all([1, 2].map(() => as(admin).post('', hallBody({ hallNumber: 9 }))));

    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  test('404 for an inactive cinema', async () => {
    const closed = await createCinema({ isActive: false });

    expectError(await as(admin).post('', hallBody(), closed._id), 404);
  });
});

describe('GET /halls and maintenance', () => {
  test('lists halls by number including maintenance; includeInactive adds deleted ones', async () => {
    await createHall(cinema._id, { hallNumber: 2, name: 'Two' });
    await createHall(cinema._id, { hallNumber: 1, name: 'One', isMaintenance: true });
    await createHall(cinema._id, { hallNumber: 3, name: 'Three', isActive: false });

    const res = await as(manager).get('');
    const all = await as(manager).get('?includeInactive=true');

    expect(res.body.data.halls.map((h) => h.name)).toEqual(['One', 'Two']);
    expect(res.body.data.halls[0].seatLayout.seats).toBeUndefined();
    expect(all.body.data.halls.map((h) => h.name)).toEqual(['One', 'Two', 'Three']);
  });

  test('maintenance hides the hall from default queries and back', async () => {
    const hall = await createHall(cinema._id);

    const on = await as(manager).patch(`/${hall._id}/maintenance`, { isMaintenance: true });
    expect(on.body.data).toMatchObject({ hall: { isMaintenance: true }, upcomingShows: 0 });
    expect(await Hall.findById(hall._id)).toBeNull();
    expect(await Hall.findById(hall._id).setOptions({ includeInactive: true })).not.toBeNull();
    expect((await request(app).get(`/api/v1/cinemas/${cinema._id}`)).body.data.cinema.halls).toEqual([]);

    await as(manager).patch(`/${hall._id}/maintenance`, { isMaintenance: false });
    expect(await Hall.findById(hall._id)).not.toBeNull();
    expect(await AuditLog.countDocuments({ action: 'hall.maintenance' })).toBe(2);
  });

  test('maintenance reports upcoming shows as a warning', async () => {
    const hall = await createHall(cinema._id);
    await showWithSeat(hall);

    const res = await as(manager).patch(`/${hall._id}/maintenance`, { isMaintenance: true });

    expect(res.body.data.upcomingShows).toBe(1);
  });
});

describe('PATCH /halls/:hallId', () => {
  test('updates metadata; a taken hallNumber is 409', async () => {
    const hall = await createHall(cinema._id, { hallNumber: 1 });
    await createHall(cinema._id, { hallNumber: 2 });

    const res = await as(manager).patch(`/${hall._id}`, { name: 'Gold Class', basePrice: 800, pricing: { vip: 1200 } });

    expect(res.body.data.hall).toMatchObject({ name: 'Gold Class', basePrice: 800, pricing: { vip: 1200 } });
    expectError(await as(manager).patch(`/${hall._id}`, { hallNumber: 2 }), 409);
    expect((await as(manager).patch(`/${hall._id}`, { hallNumber: 1 })).status).toBe(200);
  });

  test('cannot change seats through this route', async () => {
    const hall = await createHall(cinema._id);

    expectError(await as(manager).patch(`/${hall._id}`, { seatLayout: { rows: 1 } }), 422);
  });
});

describe('PATCH /halls/:hallId/seats', () => {
  test('changes seat types, multipliers and active flags; capacity follows', async () => {
    const hall = await createHall(cinema._id, { rows: 2, columns: 3 });

    const res = await as(manager).patch(`/${hall._id}/seats`, {
      seats: [
        { seatLabel: 'B1', type: 'couple', priceMultiplier: 2 },
        { seatLabel: 'b2', isActive: false },
      ],
    });

    expect(res.status).toBe(200);
    const { hall: updated, upcomingShowsWithPreviousLayout } = res.body.data;
    expect(updated.capacity).toBe(5);
    expect(updated.seatLayout.seats.find((s) => s.seatLabel === 'B1')).toMatchObject({ type: 'couple', priceMultiplier: 2 });
    expect(upcomingShowsWithPreviousLayout).toBe(0);
    expect(await AuditLog.countDocuments({ action: 'hall.seats_update' })).toBe(1);
  });

  test.each([
    ['an unknown seat', [{ seatLabel: 'Z9', type: 'vip' }]],
    ['a seat without changes', [{ seatLabel: 'A1' }]],
    ['the same seat twice', [{ seatLabel: 'A1', type: 'vip' }, { seatLabel: 'A1', isActive: false }]],
  ])('rejects %s with 422', async (_, seats) => {
    const hall = await createHall(cinema._id);

    expectError(await as(manager).patch(`/${hall._id}/seats`, { seats }), 422);
  });

  test('rejects deactivating every seat', async () => {
    const hall = await createHall(cinema._id, { rows: 1, columns: 2 });

    const res = await as(manager).patch(`/${hall._id}/seats`, {
      seats: [{ seatLabel: 'A1', isActive: false }, { seatLabel: 'A2', isActive: false }],
    });

    expectError(res, 422);
  });

  test.each(['locked', 'booked'])('refused (409) while an upcoming show has %s seats', async (status) => {
    const hall = await createHall(cinema._id);
    await showWithSeat(hall, status);

    expectError(await as(manager).patch(`/${hall._id}/seats`, { seats: [{ seatLabel: 'A1', type: 'vip' }] }), 409);
  });

  test('allowed with an upcoming show without bookings, reported as a warning', async () => {
    const hall = await createHall(cinema._id);
    await showWithSeat(hall);

    const res = await as(manager).patch(`/${hall._id}/seats`, { seats: [{ seatLabel: 'A1', type: 'vip' }] });

    expect(res.status).toBe(200);
    expect(res.body.data.upcomingShowsWithPreviousLayout).toBe(1);
  });

  test('past or cancelled shows with bookings do not block', async () => {
    const hall = await createHall(cinema._id);
    const past = await showWithSeat(hall, 'booked');
    await Show.updateOne({ _id: past._id }, { startTime: new Date(Date.now() - DAY) });
    const cancelled = await showWithSeat(hall, 'booked');
    await Show.updateOne({ _id: cancelled._id }, { status: 'cancelled' });

    expect((await as(manager).patch(`/${hall._id}/seats`, { seats: [{ seatLabel: 'A1', type: 'vip' }] })).status).toBe(200);
  });
});

describe('GET /halls/:hallId/layout', () => {
  test('returns rows × columns with nulls for gaps and default prices', async () => {
    const hall = await Hall.create({
      name: 'Gappy',
      hallNumber: 5,
      cinema: cinema._id,
      capacity: 1,
      basePrice: 400,
      pricing: { vip: 1000 },
      seatLayout: {
        rows: 2,
        columns: 3,
        aisles: ['after-column-1'],
        seats: [
          { row: 'B', number: 1, seatLabel: 'B1', type: 'vip' },
          { row: 'A', number: 1, seatLabel: 'A1' },
          { row: 'A', number: 3, seatLabel: 'A3', type: 'premium', priceMultiplier: 1.5 },
          { row: 'B', number: 3, seatLabel: 'B3', isActive: false },
        ],
      },
    });

    const res = await as(manager).get(`/${hall._id}/layout`);

    expect(res.status).toBe(200);
    const { layout } = res.body.data;
    expect(layout).toMatchObject({ rows: 2, columns: 3, aisles: ['after-column-1'] });
    expect(layout.grid.map((r) => r.row)).toEqual(['A', 'B']);
    expect(layout.grid[0].seats.map((s) => s && s.seatLabel)).toEqual(['A1', null, 'A3']);
    expect(layout.grid[0].seats[2]).toMatchObject({ type: 'premium', price: 600 });
    expect(layout.grid[1].seats[0]).toMatchObject({ type: 'vip', price: 1000 });
    expect(layout.grid[1].seats[2]).toMatchObject({ isActive: false });
    expect(layout.summary).toEqual({ totalSeats: 4, activeSeats: 3, byType: { regular: 1, premium: 1, vip: 1 } });
  });
});

describe('DELETE /halls/:hallId', () => {
  test('soft-deletes; refused with upcoming shows; idempotent', async () => {
    const busy = await createHall(cinema._id);
    await showWithSeat(busy);
    const idle = await createHall(cinema._id);

    expectError(await as(manager).delete(`/${busy._id}`), 409);
    expect((await as(manager).delete(`/${idle._id}`)).status).toBe(200);
    expect((await as(manager).delete(`/${idle._id}`)).status).toBe(200);
    expect(await Hall.findById(idle._id)).toBeNull();
    expect(await AuditLog.countDocuments({ action: 'hall.delete' })).toBe(1);
  });
});
