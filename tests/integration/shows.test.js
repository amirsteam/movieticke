const request = require('supertest');
const { Types } = require('mongoose');
const createApp = require('../../src/app');
const Show = require('../../src/models/Show.model');
const AuditLog = require('../../src/models/AuditLog.model');
const ShowService = require('../../src/services/ShowService');
const config = require('../../src/config');
const { nepalDateString } = require('../../src/utils/time');
const {
  createUser,
  createMovie,
  createCinema,
  createHall,
  authHeader,
  expectError,
} = require('../helpers');

/** /api/v1/shows and /movies/:id/showtimes (Milestone 5) */

const app = createApp();
const api = '/api/v1/shows';
const DAY = 24 * 60 * 60 * 1000;
const BUFFER = config.shows.cleaningBufferMinutes;

/** An instant `days` from now at HH:MM Nepal time, and its Nepal date */
const npt = (days, hhmm) => {
  const day = nepalDateString(new Date(Date.now() + days * DAY));
  return { at: new Date(`${day}T${hhmm}:00+05:45`), day };
};

let admin;
let manager;
let customer;
let cinema;
let hall;
let movie;
beforeEach(async () => {
  admin = await createUser({ role: 'admin' });
  manager = await createUser({ role: 'cinema_manager' });
  customer = await createUser();
  cinema = await createCinema({ name: 'QFX', manager: manager._id, location: { city: 'Kathmandu' } });
  hall = await createHall(cinema._id, {
    rows: 2,
    columns: 3,
    type: '3d',
    basePrice: 400,
    layoutOptions: { rowTypes: { B: 'vip' }, typeMultipliers: { vip: 1.5 } },
  });
  movie = await createMovie({ duration: 120, language: 'Nepali' });
});

const as = (user) => ({
  get: (path) => request(app).get(`${api}${path}`).set(authHeader(user)),
  post: (path, body) => request(app).post(`${api}${path}`).set(authHeader(user)).send(body),
  patch: (path, body) => request(app).patch(`${api}${path}`).set(authHeader(user)).send(body),
});

const showBody = (overrides = {}) => ({
  movie: movie._id.toString(),
  hall: hall._id.toString(),
  startTime: npt(2, '18:00').at.toISOString(),
  showType: '2d',
  ...overrides,
});

const schedule = async (overrides = {}, user = admin) => {
  const res = await as(user).post('', showBody(overrides));
  return res.body.data && res.body.data.show;
};

// =====================================================================
// Scheduling
// =====================================================================
describe('POST /shows', () => {
  test('copies the hall seats, sets counters, endTime, Nepal date and price snapshot', async () => {
    const start = npt(2, '18:00');

    const res = await as(admin).post('', showBody({ startTime: start.at.toISOString() }));

    expect(res.status).toBe(201);
    const show = await Show.findById(res.body.data.show._id).lean();
    expect(show.seats).toHaveLength(6);
    expect(show.seats.find((s) => s.seatLabel === 'B2')).toMatchObject({
      row: 'B', number: 2, type: 'vip', priceMultiplier: 1.5, status: 'available',
    });
    expect(show).toMatchObject({
      totalSeats: 6, availableSeats: 6, lockedSeats: 0, bookedSeats: 0,
      status: 'open_for_booking', language: 'Nepali', basePrice: 400,
      cinema: cinema._id, isLateNightShow: false, isEarlyShow: false,
    });
    expect(show.endTime.getTime() - show.startTime.getTime()).toBe((120 + BUFFER) * 60 * 1000);
    expect(show.date.toISOString()).toBe(`${start.day}T00:00:00.000Z`);
    expect(await AuditLog.countDocuments({ action: 'show.create' })).toBe(1);
  });

  test('a show at 00:30 NPT falls on that Nepal day, not the UTC day', async () => {
    const start = npt(3, '00:30'); // 18:45Z the previous UTC day

    const show = await schedule({ startTime: start.at.toISOString() });

    expect(new Date(show.startTime).getUTCDate()).not.toBe(Number(start.day.slice(8)));
    expect(show.date).toBe(`${start.day}T00:00:00.000Z`);
    expect(show.isLateNightShow).toBe(false);
    expect(show.isEarlyShow).toBe(true);
  });

  test('takes price overrides and only active hall seats', async () => {
    await hall.updateOne({ $set: { 'seatLayout.seats.0.isActive': false } });

    const show = await schedule({ basePrice: 500, pricing: { vip: 900 }, showType: '3d', subtitles: ['English'] });

    const stored = await Show.findById(show._id);
    expect(stored.seats.map((s) => s.seatLabel)).not.toContain('A1');
    expect(stored.totalSeats).toBe(5);
    expect(stored.priceForSeat({ type: 'regular', priceMultiplier: 1 })).toBe(500);
    expect(stored.priceForSeat({ type: 'vip', priceMultiplier: 1.5 })).toBe(900);
  });

  describe('overlaps in the same hall', () => {
    test('back-to-back is allowed; any overlap is 409', async () => {
      const first = await schedule({ startTime: npt(2, '10:00').at.toISOString() });
      const firstEnd = new Date(first.endTime);

      const backToBack = await as(admin).post('', showBody({ startTime: firstEnd.toISOString() }));
      const overlapping = await as(admin).post('', showBody({ startTime: new Date(firstEnd.getTime() - 60000).toISOString() }));
      const inside = await as(admin).post('', showBody({ startTime: npt(2, '10:30').at.toISOString() }));

      expect(backToBack.status).toBe(201);
      expectError(overlapping, 409);
      expectError(inside, 409);
    });

    test('a show ending inside an existing one is 409', async () => {
      await schedule({ startTime: npt(2, '14:00').at.toISOString() });

      expectError(await as(admin).post('', showBody({ startTime: npt(2, '12:30').at.toISOString() })), 409);
    });

    test('cancelled shows and other halls do not block', async () => {
      const cancelled = await schedule({ startTime: npt(2, '10:00').at.toISOString() });
      await as(admin).patch(`/${cancelled._id}/cancel`, {});
      const otherHall = await createHall(cinema._id, { type: '3d' });

      expect((await as(admin).post('', showBody({ startTime: npt(2, '10:00').at.toISOString() }))).status).toBe(201);
      expect((await as(admin).post('', showBody({ hall: otherHall._id.toString(), startTime: npt(2, '10:00').at.toISOString() }))).status).toBe(201);
    });

    test('concurrent overlapping requests: exactly one is scheduled', async () => {
      const results = await Promise.all(
        ['10:00', '10:30', '11:00', '11:30'].map((t) => as(admin).post('', showBody({ startTime: npt(2, t).at.toISOString() })))
      );

      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(3);
      expect(await Show.countDocuments({ hall: hall._id })).toBe(1);
    });
  });

  test.each([
    ['an inactive movie', async () => movie.updateOne({ isActive: false }), 409],
    ['an ended movie', async () => movie.updateOne({ status: 'ended' }), 409],
    ['a hall under maintenance', async () => hall.updateOne({ isMaintenance: true }), 409],
    ['an inactive hall', async () => hall.updateOne({ isActive: false }), 409],
    ['an inactive cinema', async () => cinema.updateOne({ isActive: false }), 409],
  ])('rejects %s', async (_, arrange, status) => {
    await arrange();

    expectError(await as(admin).post('', showBody()), status);
  });

  test('rejects unknown movie/hall (404), past start, unsupported show type (422)', async () => {
    expectError(await as(admin).post('', showBody({ movie: new Types.ObjectId().toString() })), 404);
    expectError(await as(admin).post('', showBody({ hall: new Types.ObjectId().toString() })), 404);
    expectError(await as(admin).post('', showBody({ startTime: new Date(Date.now() - 60000).toISOString() })), 422);
    const imax = await as(admin).post('', showBody({ showType: 'imax' }));
    expectError(imax, 422);
    expect(imax.body.errors[0].field).toBe('showType');
  });

  test('permissions: manager of the cinema yes; other manager, customer, anonymous no', async () => {
    const otherManager = await createUser({ role: 'cinema_manager' });

    expect((await as(manager).post('', showBody())).status).toBe(201);
    expectError(await as(otherManager).post('', showBody({ startTime: npt(3, '18:00').at.toISOString() })), 403);
    expectError(await as(customer).post('', showBody()), 403);
    expectError(await request(app).post(api).send(showBody()), 401);
  });
});

describe('POST /shows/bulk', () => {
  const times = (...hhmm) => hhmm.map((t) => npt(2, t).at.toISOString());

  test('schedules every start time', async () => {
    const res = await as(manager).post('/bulk', { ...showBody(), startTime: undefined, startTimes: times('10:00', '13:00', '16:00') });

    expect(res.status).toBe(201);
    expect(res.body.data.shows).toHaveLength(3);
    expect(await AuditLog.countDocuments({ action: 'show.create' })).toBe(3);
  });

  test('all or nothing: overlapping requests among themselves', async () => {
    const res = await as(admin).post('/bulk', { ...showBody(), startTime: undefined, startTimes: times('10:00', '11:00') });

    expectError(res, 409);
    expect(await Show.countDocuments()).toBe(0);
  });

  test('all or nothing: one clashes with an existing show', async () => {
    await schedule({ startTime: npt(2, '16:00').at.toISOString() });

    const res = await as(admin).post('/bulk', { ...showBody(), startTime: undefined, startTimes: times('10:00', '13:00', '16:30') });

    expectError(res, 409);
    expect(await Show.countDocuments()).toBe(1);
  });

  test('rejects duplicate or past start times', async () => {
    const t = times('10:00')[0];

    expectError(await as(admin).post('/bulk', { ...showBody(), startTime: undefined, startTimes: [t, t] }), 422);
    expectError(await as(admin).post('/bulk', { ...showBody(), startTime: undefined, startTimes: [new Date(Date.now() - DAY).toISOString()] }), 422);
  });
});

// =====================================================================
// Reads
// =====================================================================
describe('GET /shows', () => {
  test('upcoming shows on sale, soonest first, filtered, without seats', async () => {
    const pokhara = await createCinema({ location: { city: 'Pokhara' } });
    const pokharaHall = await createHall(pokhara._id, { type: '3d' });
    const other = await createMovie();
    const a = await schedule({ startTime: npt(2, '18:00').at.toISOString() });
    const b = await schedule({ startTime: npt(1, '18:00').at.toISOString(), showType: '3d' });
    const c = await schedule({ hall: pokharaHall._id.toString(), movie: other._id.toString() });
    const paused = await schedule({ startTime: npt(3, '18:00').at.toISOString(), status: 'scheduled' });

    const all = await request(app).get(api);
    expect(all.body.data.map((s) => s._id)).toEqual([b._id, a._id, c._id]);
    expect(all.body.data[0].seats).toBeUndefined();
    expect(all.body.data[0].movie).toMatchObject({ title: movie.title });
    expect(all.body.data[0].cinema).toMatchObject({ name: 'QFX' });

    const ids = async (query) => (await request(app).get(`${api}?${query}`)).body.data.map((s) => s._id);
    expect(await ids(`movie=${other._id}`)).toEqual([c._id]);
    expect(await ids(`cinema=${cinema._id}`)).toEqual([b._id, a._id]);
    expect(await ids('city=Pokhara')).toEqual([c._id]);
    expect(await ids(`date=${npt(1, '18:00').day}`)).toEqual([b._id]);
    expect(await ids('showType=3d')).toEqual([b._id]);
    expect(await ids(`cinema=${cinema._id}&city=Pokhara`)).toEqual([]);
    expect(await ids('limit=100')).not.toContain(paused._id);
  });

  test('sold out shows only with includeSoldOut; cancelled never', async () => {
    const soldOut = await schedule();
    await Show.updateOne({ _id: soldOut._id }, { status: 'sold_out' });
    const cancelled = await schedule({ startTime: npt(3, '18:00').at.toISOString() });
    await as(admin).patch(`/${cancelled._id}/cancel`, {});

    expect((await request(app).get(api)).body.data).toEqual([]);
    expect((await request(app).get(`${api}?includeSoldOut=true`)).body.data.map((s) => s._id)).toEqual([soldOut._id]);
  });

  test.each(['date=2026-3-1', 'city=Gotham', 'showType=8k', 'movie=nope'])('rejects %s with 422', async (q) => {
    expectError(await request(app).get(`${api}?${q}`), 422);
  });
});

describe('GET /movies/:idOrSlug/showtimes', () => {
  test('groups the day\'s shows by cinema, then hall, with times and starting prices', async () => {
    const day = npt(2, '10:00').day;
    const hall2 = await createHall(cinema._id, { type: '3d', basePrice: 300 });
    const annapurna = await createCinema({ name: 'Annapurna', location: { city: 'Pokhara' } });
    const hall3 = await createHall(annapurna._id, { type: '2d' });
    await schedule({ startTime: npt(2, '18:00').at.toISOString() });
    await schedule({ startTime: npt(2, '10:00').at.toISOString() });
    await schedule({ hall: hall2._id.toString(), startTime: npt(2, '12:00').at.toISOString() });
    await schedule({ hall: hall3._id.toString(), startTime: npt(2, '12:00').at.toISOString() });
    await schedule({ startTime: npt(3, '10:00').at.toISOString() }); // another day

    const res = await request(app).get(`/api/v1/movies/${movie.slug}/showtimes?date=${day}`);

    expect(res.status).toBe(200);
    const { cinemas, date } = res.body.data;
    expect(date).toBe(day);
    expect(cinemas.map((c) => c.cinema.name)).toEqual(['Annapurna', 'QFX']);
    const qfx = cinemas[1];
    expect(qfx.halls.map((h) => h.hall._id)).toEqual([hall._id.toString(), hall2._id.toString()]);
    expect(qfx.halls[0].shows.map((s) => s.localTime)).toEqual(['10:00', '18:00']);
    expect(qfx.halls[0].shows[0]).toMatchObject({ priceFrom: 400, availableSeats: 6, status: 'open_for_booking' });
    expect(qfx.halls[1].shows[0].priceFrom).toBe(300);

    const pokhara = await request(app).get(`/api/v1/movies/${movie._id}/showtimes?date=${day}&city=Pokhara`);
    expect(pokhara.body.data.cinemas.map((c) => c.cinema.name)).toEqual(['Annapurna']);
  });

  test('404 for an unknown movie', async () => {
    expectError(await request(app).get('/api/v1/movies/no-such-movie/showtimes'), 404);
  });
});

describe('GET /shows/:id/seats', () => {
  test('grid with types, prices and statuses; expired locks are available; own locks flagged', async () => {
    const created = await schedule({ pricing: { vip: 1000 } });
    const show = await Show.findById(created._id);
    await show.lockSeats(['A1'], customer._id);
    await show.lockSeats(['A2'], admin._id);
    await show.lockSeats(['A3'], manager._id);
    await show.confirmBooking(['A3'], manager._id, new Types.ObjectId());
    await Show.updateOne({ _id: show._id }, { $set: { 'seats.$[s].lockExpiry': new Date(Date.now() - 1000) } }, { arrayFilters: [{ 's.seatLabel': 'A2' }] });

    const anonymous = await request(app).get(`${api}/${show._id}/seats`);
    const mine = await request(app).get(`${api}/${show._id}/seats`).set(authHeader(customer));

    expect(anonymous.status).toBe(200);
    const { seatMap } = anonymous.body.data;
    expect(seatMap).toMatchObject({ rows: 2, columns: 3, show: { localTime: '18:00', isOnSale: true } });
    expect(seatMap.grid[0].seats.map((s) => s.status)).toEqual(['locked', 'available', 'booked']);
    expect(seatMap.grid[0].seats[0].mine).toBeUndefined();
    expect(seatMap.grid[1].seats[0]).toMatchObject({ seatLabel: 'B1', type: 'vip', price: 1000 });
    expect(seatMap.grid[0].seats[1].price).toBe(400);
    expect(seatMap.prices).toEqual({ regular: 400, vip: 1000 });
    expect(seatMap.summary).toEqual({ total: 6, available: 4, locked: 1, booked: 1 });

    expect(mine.body.data.seatMap.grid[0].seats[0]).toMatchObject({ status: 'locked', mine: true });
  });

  test('404 for an unknown show', async () => {
    expectError(await request(app).get(`${api}/${new Types.ObjectId()}/seats`), 404);
  });
});

// =====================================================================
// Changes
// =====================================================================
describe('PATCH /shows/:id', () => {
  test('changes the price and time while nothing is sold; time moves endTime/date', async () => {
    const show = await schedule();
    const later = npt(4, '20:00');

    const res = await as(manager).patch(`/${show._id}`, { basePrice: 550, pricing: { vip: 800 }, startTime: later.at.toISOString() });

    expect(res.status).toBe(200);
    const stored = await Show.findById(show._id).lean();
    expect(stored).toMatchObject({ basePrice: 550, pricing: { vip: 800 } });
    expect(stored.date.toISOString()).toBe(`${later.day}T00:00:00.000Z`);
    expect(stored.endTime.getTime() - stored.startTime.getTime()).toBe((120 + BUFFER) * 60000);
  });

  test.each(['locked', 'booked'])('refuses time/price changes once a seat is %s', async (state) => {
    const created = await schedule();
    const show = await Show.findById(created._id);
    await show.lockSeats(['A1'], customer._id);
    if (state === 'booked') await show.confirmBooking(['A1'], customer._id, new Types.ObjectId());

    expectError(await as(admin).patch(`/${show._id}`, { basePrice: 1 }), 409);
    expectError(await as(admin).patch(`/${show._id}`, { startTime: npt(5, '10:00').at.toISOString() }), 409);
    expect((await as(admin).patch(`/${show._id}`, { language: 'English' })).status).toBe(200);
  });

  test('moving onto another show is 409', async () => {
    await schedule({ startTime: npt(2, '10:00').at.toISOString() });
    const show = await schedule({ startTime: npt(2, '18:00').at.toISOString() });

    expectError(await as(admin).patch(`/${show._id}`, { startTime: npt(2, '11:00').at.toISOString() }), 409);
  });

  test('pausing sales stops seat locks; reopening restores them', async () => {
    const created = await schedule();
    const show = await Show.findById(created._id);

    await as(manager).patch(`/${show._id}`, { status: 'scheduled' });
    expect((await show.lockSeats(['A1'], customer._id)).success).toBe(false);

    await as(manager).patch(`/${show._id}`, { status: 'open_for_booking' });
    expect((await show.lockSeats(['A1'], customer._id)).success).toBe(true);
  });

  test('another cinema\'s manager gets 403', async () => {
    const show = await schedule();
    const otherManager = await createUser({ role: 'cinema_manager' });

    expectError(await as(otherManager).patch(`/${show._id}`, { basePrice: 1 }), 403);
  });
});

describe('PATCH /shows/:id/cancel', () => {
  test('cancels, records who and why, calls the hook, blocks seat locks; idempotent', async () => {
    const created = await schedule();
    const hook = jest.spyOn(ShowService, 'onShowCancelled');

    const res = await as(manager).patch(`/${created._id}/cancel`, { reason: 'Projector failure' });
    const again = await as(manager).patch(`/${created._id}/cancel`, {});

    expect(res.status).toBe(200);
    expect(res.body.data.show).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'Projector failure', cancelledBy: manager._id.toString() },
    });
    expect(again.status).toBe(200);
    expect(hook).toHaveBeenCalledTimes(2); // a repeat cancel re-runs the (idempotent) cascade
    expect(await AuditLog.countDocuments({ action: 'show.cancel' })).toBe(1);
    const show = await Show.findById(created._id);
    expect((await show.lockSeats(['A1'], customer._id))).toMatchObject({ success: false, unavailable: ['A1'] });
  });

  test('a started show cannot be cancelled', async () => {
    const created = await schedule();
    await Show.updateOne({ _id: created._id }, { startTime: new Date(Date.now() - 60000) });

    expectError(await as(admin).patch(`/${created._id}/cancel`, {}), 409);
  });
});
