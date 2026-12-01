const request = require('supertest');
const createApp = require('../../src/app');
const Show = require('../../src/models/Show.model');
const Booking = require('../../src/models/Booking.model');
const ShowService = require('../../src/services/ShowService');
const BookingService = require('../../src/services/BookingService');
const config = require('../../src/config');
const {
  createUser,
  createMovie,
  createCinema,
  createHall,
  authHeader,
  expectError,
} = require('../helpers');

/** /api/v1/bookings (Milestone 6) */

const app = createApp();
const api = '/api/v1/bookings';
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

let admin;
let manager;
let customer;
let other;
let cinema;
let movie;
let show;

/** Schedule a show through ShowService (so seats carry types and prices) */
const scheduleShow = async (startTime = new Date(Date.now() + 2 * DAY), hallOverrides = {}) => {
  const hall = await createHall(cinema._id, {
    rows: 2,
    columns: 3,
    basePrice: 400,
    layoutOptions: { rowTypes: { B: 'vip' }, typeMultipliers: { vip: 1.5 } },
    ...hallOverrides,
  });
  return ShowService.createShow(
    { actor: admin },
    { movie: movie._id, hall: hall._id, startTime, showType: '2d' }
  );
};

beforeEach(async () => {
  admin = await createUser({ role: 'admin' });
  manager = await createUser({ role: 'cinema_manager' });
  customer = await createUser({ firstName: 'Sita', lastName: 'Sharma' });
  other = await createUser();
  cinema = await createCinema({ name: 'QFX', manager: manager._id, location: { address: 'Sundhara' } });
  movie = await createMovie({ title: 'Kabaddi', duration: 120 });
  show = await scheduleShow();
});

const as = (user) => ({
  lock: (seatLabels, showId = show._id) =>
    request(app).post(`${api}/lock-seats`).set(authHeader(user)).send({ showId, seatLabels }),
  release: (body) => request(app).delete(`${api}/lock-seats`).set(authHeader(user)).send({ showId: show._id, ...body }),
  book: (seatLabels, showId = show._id) =>
    request(app).post(api).set(authHeader(user)).send({ showId, seatLabels }),
  get: (path) => request(app).get(`${api}${path}`).set(authHeader(user)),
});

const seatOf = async (label) => (await Show.findById(show._id).lean()).seats.find((s) => s.seatLabel === label);

// =====================================================================
// End to end
// =====================================================================
test('lock → book → list → get', async () => {
  const lock = await as(customer).lock(['A1', 'B1']);

  expect(lock.status).toBe(200);
  expect(lock.body.data).toMatchObject({
    seats: [
      { seatLabel: 'A1', type: 'regular', price: 400 },
      { seatLabel: 'B1', type: 'vip', price: 600 },
    ],
    pricing: { subtotal: 1000, serviceFee: 50, discount: 0, tax: 136.5, total: 1186.5 },
    currency: 'NPR',
    booking: null,
  });
  const lockExpiry = new Date(lock.body.data.lockExpiry);
  expect(lockExpiry.getTime() - Date.now()).toBeGreaterThan((config.booking.lockMinutes - 1) * MINUTE);

  const booked = await as(customer).book(['A1', 'B1']);

  expect(booked.status).toBe(201);
  const { booking } = booked.body.data;
  expect(booking).toMatchObject({
    status: 'pending',
    totalSeats: 2,
    seats: [
      { seatLabel: 'A1', type: 'regular', price: 400 },
      { seatLabel: 'B1', type: 'vip', price: 600 },
    ],
    pricing: { subtotal: 1000, serviceFee: 50, tax: 136.5, total: 1186.5 },
    showDetails: {
      movieTitle: 'Kabaddi',
      cinemaName: 'QFX',
      cinemaAddress: 'Sundhara, Kathmandu',
      showType: '2d',
      language: 'Nepali',
      duration: 120,
    },
    contactInfo: { name: 'Sita Sharma', email: customer.email, phone: customer.phone },
  });
  expect(booking.bookingNumber).toMatch(/^BKG-\d{8}-[A-Z0-9]{6}$/);
  expect(new Date(booking.expiresAt).getTime()).toBe(lockExpiry.getTime());
  expect(new Date(booking.showDetails.showTime).getTime()).toBe(new Date(show.startTime).getTime());

  const mine = await as(customer).get('/me');
  expect(mine.body.data.map((b) => b._id)).toEqual([booking._id]);

  const one = await as(customer).get(`/${booking._id}`);
  expect(one.body.data.booking.bookingNumber).toBe(booking.bookingNumber);
});

test('two users race for the same seat over HTTP: one 200, one 409', async () => {
  const [a, b] = await Promise.all([as(customer).lock(['A2']), as(other).lock(['A2'])]);

  expect([a.status, b.status].sort()).toEqual([200, 409]);
  const loser = a.status === 409 ? a : b;
  expect(loser.body.errors).toEqual([expect.objectContaining({ field: 'seatLabels', seatLabel: 'A2' })]);
  expect((await Show.findById(show._id)).lockedSeats).toBe(1);
});

// =====================================================================
// POST /bookings/lock-seats
// =====================================================================
describe('POST /bookings/lock-seats', () => {
  test('409 with the taken seats when any is held by someone else; nothing locked', async () => {
    await as(other).lock(['A3']);

    const res = await as(customer).lock(['A2', 'A3']);

    expectError(res, 409);
    expect(res.body.errors.map((e) => e.seatLabel)).toEqual(['A3']);
    expect((await seatOf('A2')).status).toBe('available');
  });

  test('re-locking your seats extends the hold and your pending booking', async () => {
    await as(customer).lock(['A1']);
    const { booking } = (await as(customer).book(['A1'])).body.data;
    const soon = new Date(Date.now() + MINUTE);
    await Show.updateOne({ _id: show._id }, { $set: { 'seats.$[s].lockExpiry': soon } }, { arrayFilters: [{ 's.seatLabel': 'A1' }] });
    await Booking.updateOne({ _id: booking._id }, { expiresAt: soon });

    const res = await as(customer).lock(['A1']);

    expect(res.status).toBe(200);
    const newExpiry = new Date(res.body.data.lockExpiry).getTime();
    expect(newExpiry).toBeGreaterThan(soon.getTime());
    expect(res.body.data.booking._id).toBe(booking._id);
    expect((await Booking.findById(booking._id)).expiresAt.getTime()).toBe(newExpiry);
  });

  test('locking a different selection expires the pending booking and frees its seats', async () => {
    await as(customer).lock(['A1']);
    const { booking } = (await as(customer).book(['A1'])).body.data;

    const res = await as(customer).lock(['A2']);

    expect(res.status).toBe(200);
    expect((await Booking.findById(booking._id)).status).toBe('expired');
    expect((await seatOf('A1')).status).toBe('available');
    expect((await seatOf('A2')).status).toBe('locked');
  });

  test('an abandoned selection is released when you lock another', async () => {
    await as(customer).lock(['A1', 'A2']);

    await as(customer).lock(['A2', 'A3']);

    expect((await seatOf('A1')).status).toBe('available');
    expect((await Show.findById(show._id)).lockedSeats).toBe(2);
  });

  test.each([
    ['more seats than MAX_SEATS_PER_BOOKING', () => Array.from({ length: config.booking.maxSeatsPerBooking + 1 }, (_, i) => `C${i + 1}`), 422],
    ['an unknown seat', () => ['Z9'], 422],
    ['duplicate seats', () => ['A1', 'A1'], 422],
    ['no seats', () => [], 422],
  ])('rejects %s', async (_, labels, status) => {
    expectError(await as(customer).lock(labels()), status);
  });

  test.each([
    ['paused (scheduled)', { status: 'scheduled' }],
    ['cancelled', { status: 'cancelled' }],
    ['sold out', { status: 'sold_out' }],
  ])('409 when the show is %s', async (_, update) => {
    await Show.updateOne({ _id: show._id }, update);

    expectError(await as(customer).lock(['A1']), 409);
  });

  test('409 inside the booking cutoff before showtime', async () => {
    const soon = await scheduleShow(new Date(Date.now() + (config.booking.cutoffMinutes - 5) * MINUTE));

    const res = await as(customer).lock(['A1'], soon._id);

    expectError(res, 409);
    expect(res.body.message).toMatch(/minutes before the show/);
  });

  test('404 for an unknown show; 401 without a token', async () => {
    expectError(await as(customer).lock(['A1'], '64b000000000000000000000'), 404);
    expectError(await request(app).post(`${api}/lock-seats`).send({ showId: show._id, seatLabels: ['A1'] }), 401);
  });
});

// =====================================================================
// DELETE /bookings/lock-seats
// =====================================================================
describe('DELETE /bookings/lock-seats', () => {
  test('releases all your holds on the show and expires your pending booking', async () => {
    await as(customer).lock(['A1', 'A2']);
    const { booking } = (await as(customer).book(['A1', 'A2'])).body.data;
    await as(other).lock(['A3']);

    const res = await as(customer).release({});

    expect(res.body.data).toEqual({ released: ['A1', 'A2'], expiredBooking: booking._id });
    expect((await Booking.findById(booking._id)).status).toBe('expired');
    expect((await seatOf('A3')).status).toBe('locked'); // not yours, untouched
  });

  test('releases only the listed seats', async () => {
    await as(customer).lock(['A1', 'A2']);

    const res = await as(customer).release({ seatLabels: ['A2'] });

    expect(res.body.data.released).toEqual(['A2']);
    expect((await seatOf('A1')).status).toBe('locked');
  });
});

// =====================================================================
// POST /bookings
// =====================================================================
describe('POST /bookings', () => {
  test('409 for seats you do not hold: never locked, held by someone else, or expired', async () => {
    await as(other).lock(['A2']);
    await as(customer).lock(['A3']);
    await Show.updateOne({ _id: show._id }, { $set: { 'seats.$[s].lockExpiry': new Date(Date.now() - 1000) } }, { arrayFilters: [{ 's.seatLabel': 'A3' }] });

    for (const label of ['A1', 'A2', 'A3']) {
      const res = await as(customer).book([label]);
      expectError(res, 409);
      expect(res.body.errors[0].seatLabel).toBe(label);
    }
    expect(await Booking.countDocuments()).toBe(0);
  });

  test('is idempotent: the same request returns the existing pending booking', async () => {
    await as(customer).lock(['A1']);

    const first = await as(customer).book(['A1']);
    const second = await as(customer).book(['A1']);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.data.booking._id).toBe(first.body.data.booking._id);
  });

  test('parallel identical requests create one booking', async () => {
    await as(customer).lock(['A1', 'A2']);

    const results = await Promise.all([1, 2, 3].map(() => as(customer).book(['A1', 'A2'])));

    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(results.map((r) => r.body.data.booking._id)).size).toBe(1);
    expect(await Booking.countDocuments()).toBe(1);
  });

  test('409 when a pending booking for other seats exists', async () => {
    await as(customer).lock(['A1']);
    await as(customer).book(['A1']);
    await (await Show.findById(show._id)).lockSeats(['A2'], customer._id); // bypassing the API

    expectError(await as(customer).book(['A2']), 409);
  });
});

// =====================================================================
// Reads
// =====================================================================
describe('GET /bookings/:id', () => {
  let bookingId;
  beforeEach(async () => {
    await as(customer).lock(['A1']);
    bookingId = (await as(customer).book(['A1'])).body.data.booking._id;
  });

  test('owner, admin and the cinema manager can read it', async () => {
    for (const user of [customer, admin, manager]) {
      expect((await as(user).get(`/${bookingId}`)).status).toBe(200);
    }
  });

  test('anyone else gets 404', async () => {
    const otherManager = await createUser({ role: 'cinema_manager' });

    expectError(await as(other).get(`/${bookingId}`), 404);
    expectError(await as(otherManager).get(`/${bookingId}`), 404);
    expectError(await request(app).get(`${api}/${bookingId}`), 401);
    expectError(await as(customer).get('/not-an-id'), 422);
  });
});

describe('GET /bookings/me', () => {
  test('scopes: upcoming (live pending + confirmed), past (expired, cancelled or shown)', async () => {
    await as(customer).lock(['A1']);
    const live = (await as(customer).book(['A1'])).body.data.booking;
    const base = (await Booking.findById(live._id)).toObject();
    const make = (overrides) => Booking.create({ ...base, _id: undefined, bookingNumber: undefined, status: 'confirmed', ...overrides });
    const confirmed = await make({ show: (await scheduleShow())._id });
    const shown = await make({ show: (await scheduleShow())._id, showDetails: { ...base.showDetails, showTime: new Date(Date.now() - DAY) } });
    const timedOut = await make({ show: (await scheduleShow())._id, status: 'pending', expiresAt: new Date(Date.now() - MINUTE) });
    await make({ user: other._id, show: (await scheduleShow())._id }); // someone else's

    const ids = async (scope) => (await as(customer).get(`/me?scope=${scope}`)).body.data.map((b) => b._id).sort();

    expect(await ids('upcoming')).toEqual([live._id, confirmed._id.toString()].sort());
    expect(await ids('past')).toEqual([shown._id.toString(), timedOut._id.toString()].sort());
    expect(await ids('all')).toHaveLength(4);
    expect((await as(customer).get('/me?status=confirmed')).body.pagination.total).toBe(2);
  });
});

// =====================================================================
// expireBooking (used by the Milestone 8 job)
// =====================================================================
describe('BookingService.expireBooking', () => {
  test('expires a pending booking, releases its seats, and is idempotent', async () => {
    await as(customer).lock(['A1', 'A2']);
    const { booking } = (await as(customer).book(['A1', 'A2'])).body.data;
    const doc = await Booking.findById(booking._id);

    const first = await BookingService.expireBooking(doc);
    const second = await BookingService.expireBooking(doc);

    expect(first.status).toBe('expired');
    expect(second.status).toBe('expired');
    const stored = await Show.findById(show._id);
    expect(stored).toMatchObject({ lockedSeats: 0, availableSeats: 6 });
  });

  test('leaves a confirmed booking alone', async () => {
    await as(customer).lock(['A1']);
    const { booking } = (await as(customer).book(['A1'])).body.data;
    await Booking.updateOne({ _id: booking._id }, { status: 'confirmed' });

    const result = await BookingService.expireBooking(await Booking.findById(booking._id));

    expect(result.status).toBe('confirmed');
    expect((await seatOf('A1')).status).toBe('locked');
  });
});
