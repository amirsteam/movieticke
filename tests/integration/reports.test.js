const request = require('supertest');
const { Types } = require('mongoose');
const createApp = require('../../src/app');
const Booking = require('../../src/models/Booking.model');
const Payment = require('../../src/models/Payment.model');
const Show = require('../../src/models/Show.model');
const {
  createUser,
  createCinema,
  createShow,
  authHeader,
  expectError,
} = require('../helpers');

/** Reports, dashboards, door lists and lookup (Milestone 10) */

const app = createApp();
const DAY = 24 * 60 * 60 * 1000;
const MOVIE_ALPHA = new Types.ObjectId();
const MOVIE_BETA = new Types.ObjectId();

let admin;
let managerA;
let managerB;
let cinemaA;
let cinemaB;

const get = (user, path, headers = {}) =>
  request(app).get(`/api/v1${path}`).set(authHeader(user)).set(headers);

/** A paid booking, created directly with exact amounts and times */
const sale = (overrides) => Booking.create({
  user: new Types.ObjectId(),
  show: new Types.ObjectId(),
  seats: [{ seatLabel: 'A1', type: 'regular', price: 400 }],
  totalSeats: 1,
  pricing: { subtotal: 400, total: 400 },
  status: 'confirmed',
  contactInfo: { name: 'Test Customer', email: 'buyer@example.com', phone: '9800000001' },
  ...overrides,
});

beforeEach(async () => {
  admin = await createUser({ role: 'admin' });
  managerA = await createUser({ role: 'cinema_manager' });
  managerB = await createUser({ role: 'cinema_manager' });
  cinemaA = await createCinema({ name: 'Cinema A', manager: managerA._id });
  cinemaB = await createCinema({ name: 'Cinema B', manager: managerB._id });
});

// =====================================================================
// Sales report on a fixed dataset (amounts hand-computed below)
// =====================================================================
describe('sales report', () => {
  beforeEach(async () => {
    const a = { cinema: cinemaA._id, showDetails: { cinemaName: 'Cinema A' } };
    const b = { cinema: cinemaB._id, showDetails: { cinemaName: 'Cinema B' } };
    const alpha = { movie: MOVIE_ALPHA, movieTitle: 'Alpha' };
    const beta = { movie: MOVIE_BETA, movieTitle: 'Beta' };
    const book = (where, what, extra) => sale({
      ...where,
      movie: what.movie,
      showDetails: { ...where.showDetails, movieTitle: what.movieTitle },
      ...extra,
    });

    // 18:14Z = 23:59 NPT on 11-09; 18:16Z = 00:01 NPT on 11-10 (same UTC day)
    await book(a, alpha, { confirmedAt: new Date('2026-11-09T18:14:00Z'), totalSeats: 2, pricing: { subtotal: 1000, total: 1186.5 } });
    await book(a, beta, { confirmedAt: new Date('2026-11-09T18:16:00Z'), totalSeats: 1, pricing: { subtotal: 500, total: 593.25 } });
    await book(b, alpha, {
      confirmedAt: new Date('2026-11-10T10:00:00Z'), totalSeats: 3, pricing: { subtotal: 1500, total: 1779.75 },
      status: 'refunded', cancellation: { refundAmount: 889.88, refundStatus: 'processed' },
    });
    await book(b, beta, {
      confirmedAt: new Date('2026-11-11T05:00:00Z'), totalSeats: 1, pricing: { subtotal: 506, total: 600.1 },
      status: 'cancelled', cancellation: { refundAmount: 300.05, refundStatus: 'pending' }, // not yet refunded
    });
    await book(a, alpha, { status: 'pending' }); // never confirmed
    await book(a, alpha, { confirmedAt: new Date('2026-11-20T05:00:00Z') }); // outside the range
  });

  const report = (user, query, headers) => get(user, `/admin/reports/sales?${query}`, headers);

  test('by Nepal day: midnight NPT splits the UTC day; pending refunds are not deducted', async () => {
    const res = await report(admin, 'from=2026-11-09&to=2026-11-11&groupBy=day');

    expect(res.status).toBe(200);
    expect(res.body.data.rows).toEqual([
      { date: '2026-11-09', bookings: 1, tickets: 2, gross: 1186.5, refunded: 0, net: 1186.5 },
      { date: '2026-11-10', bookings: 2, tickets: 4, gross: 2373, refunded: 889.88, net: 1483.12 },
      { date: '2026-11-11', bookings: 1, tickets: 1, gross: 600.1, refunded: 0, net: 600.1 },
    ]);
    expect(res.body.data.totals).toEqual({ bookings: 4, tickets: 7, gross: 4159.6, refunded: 889.88, net: 3269.72 });
    expect(res.body.data).toMatchObject({ timezone: 'Asia/Kathmandu', currency: 'NPR' });
  });

  test('a single Nepal day excludes 23:59 the evening before', async () => {
    const res = await report(admin, 'from=2026-11-10&to=2026-11-10');

    expect(res.body.data.totals).toMatchObject({ bookings: 2, gross: 2373 });
  });

  test('by movie and by cinema, biggest first', async () => {
    const byMovie = await report(admin, 'from=2026-11-09&to=2026-11-11&groupBy=movie');
    const byCinema = await report(admin, 'from=2026-11-09&to=2026-11-11&groupBy=cinema');

    expect(byMovie.body.data.rows).toEqual([
      { movie: MOVIE_ALPHA.toString(), name: 'Alpha', bookings: 2, tickets: 5, gross: 2966.25, refunded: 889.88, net: 2076.37 },
      { movie: MOVIE_BETA.toString(), name: 'Beta', bookings: 2, tickets: 2, gross: 1193.35, refunded: 0, net: 1193.35 },
    ]);
    expect(byCinema.body.data.rows.map((r) => [r.name, r.gross, r.net])).toEqual([
      ['Cinema B', 2379.85, 1489.97],
      ['Cinema A', 1779.75, 1779.75],
    ]);
  });

  test('CSV via ?format=csv or Accept: text/csv', async () => {
    const res = await report(admin, 'from=2026-11-09&to=2026-11-11&groupBy=movie&format=csv');
    const viaAccept = await report(admin, 'from=2026-11-09&to=2026-11-11&groupBy=day', { Accept: 'text/csv' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="sales-all-movie-2026-11-09-to-2026-11-11.csv"');
    expect(res.text).toBe(
      'movie_id,movie,bookings,tickets,gross_npr,refunded_npr,net_npr\r\n' +
      `${MOVIE_ALPHA},Alpha,2,5,2966.25,889.88,2076.37\r\n` +
      `${MOVIE_BETA},Beta,2,2,1193.35,0,1193.35\r\n`
    );
    expect(viaAccept.text.split('\r\n')[0]).toBe('date,bookings,tickets,gross_npr,refunded_npr,net_npr');
  });

  test('CSV cells are escaped, including spreadsheet formulas', async () => {
    await sale({ movie: new Types.ObjectId(), confirmedAt: new Date('2026-10-01T05:00:00Z'), showDetails: { movieTitle: '=HYPERLINK("http://evil","Click"), part 2' } });

    const res = await report(admin, 'from=2026-10-01&to=2026-10-01&groupBy=movie&format=csv');

    expect(res.text.split('\r\n')[1]).toContain('"\'=HYPERLINK(""http://evil"",""Click""), part 2"');
  });

  test('managers see only their cinemas', async () => {
    const mine = await get(managerA, '/manager/reports/sales?from=2026-11-09&to=2026-11-11');
    const theirs = await get(managerB, '/manager/reports/sales?from=2026-11-09&to=2026-11-11');
    const nobody = await createUser({ role: 'cinema_manager' });

    expect(mine.body.data.totals).toMatchObject({ bookings: 2, gross: 1779.75 });
    expect(theirs.body.data.totals).toMatchObject({ bookings: 2, gross: 2379.85, refunded: 889.88 });
    expect((await get(nobody, '/manager/reports/sales?from=2026-11-09&to=2026-11-11')).body.data.rows).toEqual([]);
  });

  test('validation and access', async () => {
    expectError(await report(admin, 'from=2026-11-11&to=2026-11-09'), 422);
    expectError(await report(admin, 'from=2025-01-01&to=2026-11-09'), 422);
    expectError(await report(admin, 'from=2026-11-9'), 422);
    expectError(await report(admin, 'groupBy=week'), 422);
    expectError(await report(managerA, 'from=2026-11-09'), 403);
    expectError(await get(admin, '/manager/reports/sales'), 403);
  });

  test('the report queries use the confirmedAt indexes', async () => {
    const all = await Booking.aggregate([{ $match: { confirmedAt: { $gte: new Date('2026-11-09') } } }]).explain('queryPlanner');
    const scoped = await Booking.aggregate([
      { $match: { confirmedAt: { $gte: new Date('2026-11-09') }, cinema: { $in: [cinemaA._id] } } },
    ]).explain('queryPlanner');

    expect(JSON.stringify(all)).toMatch(/"IXSCAN".*"indexName":"confirmedAt_1"|"indexName":"confirmedAt_1".*"IXSCAN"/);
    expect(JSON.stringify(scoped)).toContain('"indexName":"cinema_1_confirmedAt_1"');
  });
});

// =====================================================================
// Dashboards
// =====================================================================
describe('dashboards', () => {
  beforeEach(async () => {
    const now = Date.now();
    await sale({ cinema: cinemaA._id, movie: MOVIE_ALPHA, showDetails: { movieTitle: 'Alpha' }, totalSeats: 3, confirmedAt: new Date(now - 1000) });
    await sale({ cinema: cinemaA._id, movie: MOVIE_BETA, showDetails: { movieTitle: 'Beta' }, confirmedAt: new Date(now - 3 * DAY) });
    await sale({ cinema: cinemaB._id, movie: MOVIE_BETA, showDetails: { movieTitle: 'Beta' }, totalSeats: 4, confirmedAt: new Date(now - 20 * DAY) });
    await sale({ cinema: cinemaB._id, movie: MOVIE_ALPHA, showDetails: { movieTitle: 'Alpha' }, confirmedAt: new Date(now - 40 * DAY) });

    const full = await createShow({ seatCount: 4, cinema: cinemaA._id });
    const quiet = await createShow({ seatCount: 4, cinema: cinemaB._id });
    await Show.updateOne({ _id: full._id }, { status: 'completed', bookedSeats: 3, startTime: new Date(now - 2 * DAY) });
    await Show.updateOne({ _id: quiet._id }, { status: 'completed', bookedSeats: 1, startTime: new Date(now - 2 * DAY) });

    const payment = { user: new Types.ObjectId(), amount: 400, paymentMethod: 'mock', status: 'success' };
    await Payment.create({ ...payment, refund: { amount: 400, status: 'pending', requestedAt: new Date() } });
    await Payment.create({ ...payment, requiresRefund: true });
    await Payment.create({ ...payment, refund: { amount: 400, status: 'completed' } });
  });

  test('admin: users, sales windows, top movies, occupancy, pending refunds', async () => {
    const res = await get(admin, '/admin/dashboard');

    expect(res.status).toBe(200);
    const { users, sales, topMovies, occupancy, pendingRefunds } = res.body.data;
    expect(users.find((u) => u._id === 'cinema_manager')).toMatchObject({ count: 2 });
    expect(sales.today).toMatchObject({ bookings: 1, tickets: 3, gross: 400 });
    expect(sales.last7Days).toMatchObject({ bookings: 2, tickets: 4 });
    expect(sales.last30Days).toMatchObject({ bookings: 3, tickets: 8, net: 1200 });
    expect(topMovies.map((m) => [m.title, m.tickets])).toEqual([['Beta', 5], ['Alpha', 3]]);
    expect(occupancy).toEqual({ completedShows: 2, averagePercent: 50 });
    expect(pendingRefunds).toBe(2);
  });

  test('manager: only their cinemas', async () => {
    const res = await get(managerA, '/manager/dashboard');

    expect(res.status).toBe(200);
    expect(res.body.data.cinemas.map((c) => c.name)).toEqual(['Cinema A']);
    expect(res.body.data.sales.last30Days).toMatchObject({ bookings: 2, tickets: 4 });
    expect(res.body.data.occupancy).toEqual({ completedShows: 1, averagePercent: 75 });
    expect(res.body.data.pendingRefunds).toBeUndefined();
    expectError(await get(managerA, '/admin/dashboard'), 403);
  });
});

// =====================================================================
// Door list and lookup
// =====================================================================
describe('GET /manager/shows/:id/bookings', () => {
  test('paid bookings with seats and check-in state; other managers get 404', async () => {
    const show = await createShow({ cinema: cinemaA._id });
    await sale({ show: show._id, bookingNumber: 'BKG-20261201-BBBBBB', contactInfo: { name: 'Hari', phone: '9800000002' }, seats: [{ seatLabel: 'A2', type: 'regular', price: 400 }], checkedIn: true, checkedInAt: new Date() });
    await sale({ show: show._id, bookingNumber: 'BKG-20261201-AAAAAA', contactInfo: { name: 'Sita', phone: '9800000001' }, totalSeats: 2, seats: [{ seatLabel: 'A3', type: 'regular', price: 400 }, { seatLabel: 'A4', type: 'regular', price: 400 }] });
    await sale({ show: show._id, status: 'cancelled' });

    const res = await get(managerA, `/manager/shows/${show._id}/bookings`);

    expect(res.status).toBe(200);
    expect(res.body.data.summary).toEqual({ bookings: 2, tickets: 3, checkedIn: 1 });
    expect(res.body.data.attendees.map((a) => [a.bookingNumber, a.name, a.seats, a.checkedIn])).toEqual([
      ['BKG-20261201-AAAAAA', 'Sita', ['A3', 'A4'], false],
      ['BKG-20261201-BBBBBB', 'Hari', ['A2'], true],
    ]);
    expectError(await get(managerB, `/manager/shows/${show._id}/bookings`), 404);
    expect((await get(admin, `/manager/shows/${show._id}/bookings`)).status).toBe(200);
    expectError(await get(await createUser(), `/manager/shows/${show._id}/bookings`), 403);
  });
});

describe('GET /admin/lookup', () => {
  test('finds bookings and payments by booking number, transaction id, phone or email', async () => {
    const customer = await createUser({ email: 'ram@example.com', phone: '9841111111' });
    const booking = await sale({ user: customer._id, bookingNumber: 'BKG-20261201-XYZ123' });
    const payment = await Payment.create({ user: customer._id, booking: booking._id, amount: 400, paymentMethod: 'mock', status: 'success' });
    await sale({}); // someone else's

    const ids = async (q) => {
      const res = await get(admin, `/admin/lookup?q=${encodeURIComponent(q)}`);
      return [res.body.data.bookings.map((b) => b._id), res.body.data.payments.map((p) => p._id)];
    };

    expect(await ids('bkg-20261201-xyz')).toEqual([[booking._id.toString()], []]);
    expect(await ids(payment.transactionId)).toEqual([[], [payment._id.toString()]]);
    expect(await ids('9841111111')).toEqual([[booking._id.toString()], [payment._id.toString()]]);
    expect(await ids('RAM@example.com')).toEqual([[booking._id.toString()], [payment._id.toString()]]);
    expect(await ids('BKG.*')).toEqual([[], []]);
  });

  test('needs 3+ characters and the admin role', async () => {
    expectError(await get(admin, '/admin/lookup?q=ab'), 422);
    expectError(await get(managerA, '/admin/lookup?q=abc'), 403);
  });
});
