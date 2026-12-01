const request = require('supertest');
const createApp = require('../../src/app');
const config = require('../../src/config');
const Show = require('../../src/models/Show.model');
const Booking = require('../../src/models/Booking.model');
const Payment = require('../../src/models/Payment.model');
const Movie = require('../../src/models/Movie.model');
const ShowService = require('../../src/services/ShowService');
const BookingService = require('../../src/services/BookingService');
const { gateways } = require('../../src/services/payments');
const { sign } = require('../../src/services/payments/EsewaGateway');
const {
  createUser,
  createMovie,
  createCinema,
  createHall,
  authHeader,
  expectError,
} = require('../helpers');

/** /api/v1/payments (Milestone 7) */

const app = createApp();
const DAY = 24 * 60 * 60 * 1000;
const respond = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let admin;
let customer;
let other;
let movie;
let show;
let booking;

beforeEach(async () => {
  gateways.mock.clear();
  admin = await createUser({ role: 'admin' });
  customer = await createUser();
  other = await createUser();
  const cinema = await createCinema();
  const hall = await createHall(cinema._id, { rows: 1, columns: 4, basePrice: 400 });
  movie = await createMovie();
  show = await ShowService.createShow(
    { actor: admin },
    { movie: movie._id, hall: hall._id, startTime: new Date(Date.now() + 2 * DAY), showType: '2d' }
  );
  await request(app).post('/api/v1/bookings/lock-seats').set(authHeader(customer)).send({ showId: show._id, seatLabels: ['A1', 'A2'] });
  booking = (await request(app).post('/api/v1/bookings').set(authHeader(customer)).send({ showId: show._id, seatLabels: ['A1', 'A2'] })).body.data.booking;
});

const as = (user) => ({
  initiate: (body) => request(app).post('/api/v1/payments/initiate').set(authHeader(user)).send({ bookingId: booking._id, method: 'mock', ...body }),
  verify: (body) => request(app).post('/api/v1/payments/verify').set(authHeader(user)).send(body),
  get: (path) => request(app).get(`/api/v1/payments${path}`).set(authHeader(user)),
});

const pay = async (verifyBody = {}) => {
  const { payment } = (await as(customer).initiate()).body.data;
  return as(customer).verify({ transactionId: payment.transactionId, ...verifyBody });
};

const seats = async () => (await Show.findById(show._id).lean()).seats;

// =====================================================================
// Initiate
// =====================================================================
describe('POST /payments/initiate', () => {
  test('creates an initiated payment for the booking total and returns the redirect', async () => {
    const res = await as(customer).initiate();

    expect(res.status).toBe(201);
    expect(res.body.data.payment).toMatchObject({
      status: 'initiated',
      amount: booking.pricing.total,
      currency: 'NPR',
      paymentMethod: 'mock',
      booking: booking._id,
    });
    expect(res.body.data.payment.transactionId).toMatch(/^TXN-\d{8}-[A-Z0-9]{10}$/);
    expect(res.body.data.redirect).toMatchObject({ method: 'GET' });
    expect(new Date(res.body.data.expiresAt).getTime()).toBe(new Date(booking.expiresAt).getTime());
  });

  test('reuses the open payment for the same booking and method', async () => {
    const first = await as(customer).initiate();
    const second = await as(customer).initiate();

    expect(second.body.data.payment._id).toBe(first.body.data.payment._id);
    expect(await Payment.countDocuments()).toBe(1);
  });

  test('lists only configured methods; unconfigured ones are 422', async () => {
    expect((await request(app).get('/api/v1/payments/methods')).body.data.methods).toEqual(['mock']);

    const res = await as(customer).initiate({ method: 'khalti' });
    expectError(res, 422);
    expect(res.body.errors[0].field).toBe('method');
  });

  test('another user\'s booking is 404; expired or paid bookings are 409', async () => {
    expectError(await as(other).initiate(), 404);

    await Booking.updateOne({ _id: booking._id }, { expiresAt: new Date(Date.now() - 1000) });
    expectError(await as(customer).initiate(), 409);

    await Booking.updateOne({ _id: booking._id }, { status: 'confirmed', expiresAt: new Date(Date.now() + 60000) });
    const paid = await as(customer).initiate();
    expectError(paid, 409);
    expect(paid.body.message).toMatch(/already paid/);
  });
});

// =====================================================================
// Settle (mock gateway)
// =====================================================================
describe('settling a payment', () => {
  test('success: payment, booking, seats, show and movie counters change together', async () => {
    const res = await pay();

    expect(res.status).toBe(200);
    expect(res.body.data.outcome).toBe('confirmed');
    expect(res.body.data.payment).toMatchObject({ status: 'success', isVerified: true, requiresRefund: false });
    expect(res.body.data.payment.paymentGatewayId).toMatch(/^MOCK-/);
    expect(res.body.data.booking).toMatchObject({ status: 'confirmed', payment: res.body.data.payment._id });
    expect(res.body.data.booking.expiresAt).toBeUndefined();

    const stored = await Show.findById(show._id).lean();
    expect(stored.seats.filter((s) => s.status === 'booked').map((s) => s.bookedBy.toString())).toEqual([booking._id, booking._id]);
    expect(stored).toMatchObject({ bookedSeats: 2, lockedSeats: 0, totalBookings: 1, revenue: booking.pricing.subtotal });
    expect(await Movie.findById(movie._id).lean()).toMatchObject({ totalBookings: 1, popularity: 4 });
  });

  test('a repeated verify is a no-op returning the same result', async () => {
    const first = await pay();
    const again = await as(customer).verify({ transactionId: first.body.data.payment.transactionId });

    expect(again.body.data.outcome).toBe('already_processed');
    expect(again.body.data.booking.status).toBe('confirmed');
    expect((await Movie.findById(movie._id)).totalBookings).toBe(1);
    expect((await Show.findById(show._id)).totalBookings).toBe(1);
  });

  test('parallel verifies confirm exactly once', async () => {
    const { payment } = (await as(customer).initiate()).body.data;

    const results = await Promise.all([1, 2, 3].map(() => as(customer).verify({ transactionId: payment.transactionId })));

    expect(results.map((r) => r.body.data.outcome).sort()).toEqual(['already_processed', 'already_processed', 'confirmed']);
    expect((await Movie.findById(movie._id)).totalBookings).toBe(1);
    expect((await Show.findById(show._id)).bookedSeats).toBe(2);
  });

  test('an amount mismatch is rejected: payment failed and flagged, booking untouched', async () => {
    const { payment } = (await as(customer).initiate()).body.data;
    gateways.mock.setOutcome(payment.transactionId, { status: 'success', amount: 1 });

    const res = await as(customer).verify({ transactionId: payment.transactionId });

    expect(res.body.data.outcome).toBe('amount_mismatch');
    expect(res.body.data.payment).toMatchObject({ status: 'failed', failureCode: 'AMOUNT_MISMATCH', requiresRefund: true });
    expect(res.body.data.booking.status).toBe('pending');
    expect((await seats()).map((s) => s.status)).toEqual(['locked', 'locked', 'available', 'available']);
  });

  test('late payment (booking already expired): success flagged for refund, nothing confirmed', async () => {
    const { payment } = (await as(customer).initiate()).body.data;
    await BookingService.expireBooking(await Booking.findById(booking._id));

    const res = await as(customer).verify({ transactionId: payment.transactionId });

    expect(res.body.data.outcome).toBe('late');
    expect(res.body.data.payment).toMatchObject({ status: 'success', requiresRefund: true });
    expect(res.body.data.booking.status).toBe('expired');
    expect((await seats()).every((s) => s.status === 'available')).toBe(true);
    expect((await Movie.findById(movie._id)).totalBookings).toBe(0);
  });

  test('late payment (seat hold ran out): flagged, and the stale booking expires', async () => {
    const { payment } = (await as(customer).initiate()).body.data;
    await Show.updateOne({ _id: show._id }, { $set: { 'seats.$[].lockExpiry': new Date(Date.now() - 1000) } });

    const res = await as(customer).verify({ transactionId: payment.transactionId });

    expect(res.body.data.outcome).toBe('late');
    expect(res.body.data.payment.requiresRefund).toBe(true);
    expect((await Booking.findById(booking._id)).status).toBe('expired');
  });

  test.each(['failed', 'cancelled'])('%s: payment marked, booking expired, seats released', async (mockStatus) => {
    const res = await pay({ mockStatus });

    expect(res.body.data.outcome).toBe(mockStatus);
    expect(res.body.data.payment.status).toBe(mockStatus);
    expect(res.body.data.booking.status).toBe('expired');
    expect((await seats()).every((s) => s.status === 'available')).toBe(true);
  });

  test('pending: nothing changes yet', async () => {
    const res = await pay({ mockStatus: 'pending' });

    expect(res.body.data.outcome).toBe('pending');
    expect(res.body.data.payment.status).toBe('pending');
    expect(res.body.data.booking.status).toBe('pending');
  });

  test('only the owner or an admin can verify', async () => {
    const { payment } = (await as(customer).initiate()).body.data;

    expectError(await as(other).verify({ transactionId: payment.transactionId }), 404);
    expect((await as(admin).verify({ transactionId: payment.transactionId })).body.data.outcome).toBe('confirmed');
  });
});

// =====================================================================
// Gateway callbacks (real gateway code, HTTP mocked)
// =====================================================================
describe('GET /payments/esewa/callback', () => {
  const esewa = { productCode: 'EPAYTEST', secretKey: 'test-esewa-secret', formUrl: 'https://esewa.test/form', statusUrl: 'https://esewa.test/status/' };
  const original = { ...config.payment.esewa };
  beforeEach(() => Object.assign(config.payment.esewa, esewa));
  afterEach(() => Object.assign(config.payment.esewa, original));

  const callbackData = (payment) => {
    const data = {
      transaction_code: '000AWEO',
      status: 'COMPLETE',
      total_amount: String(payment.amount),
      transaction_uuid: payment.transactionId,
      product_code: 'EPAYTEST',
      signed_field_names: 'transaction_code,status,total_amount,transaction_uuid,product_code,signed_field_names',
    };
    data.signature = sign(data, data.signed_field_names.split(','), esewa.secretKey);
    return Buffer.from(JSON.stringify(data)).toString('base64');
  };

  test('verifies the signature, confirms with the status API, and redirects to the client', async () => {
    const init = await as(customer).initiate({ method: 'esewa' });
    const { payment, redirect } = init.body.data;
    expect(redirect.method).toBe('POST');
    const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(
      respond(200, { status: 'COMPLETE', total_amount: payment.amount, transaction_uuid: payment.transactionId, ref_id: '0007G36' })
    );

    const res = await request(app).get(`/api/v1/payments/esewa/callback?data=${encodeURIComponent(callbackData(payment))}`);

    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('/payment/result?outcome=confirmed');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toContain(`transaction_uuid=${payment.transactionId}`);
    expect((await Booking.findById(booking._id)).status).toBe('confirmed');
    expect((await Payment.findById(payment._id)).paymentGatewayId).toBe('0007G36');
  });

  test('the status API wins over the redirect: COMPLETE in data but PENDING upstream', async () => {
    const { payment } = (await as(customer).initiate({ method: 'esewa' })).body.data;
    jest.spyOn(global, 'fetch').mockResolvedValue(respond(200, { status: 'PENDING', total_amount: payment.amount }));

    const res = await request(app).get(`/api/v1/payments/esewa/callback?data=${encodeURIComponent(callbackData(payment))}`);

    expect(res.headers.location).toContain('outcome=pending');
    expect((await Booking.findById(booking._id)).status).toBe('pending');
  });

  test('a forged callback is rejected before any lookup', async () => {
    const { payment } = (await as(customer).initiate({ method: 'esewa' })).body.data;
    const fetch = jest.spyOn(global, 'fetch');
    const forged = JSON.parse(Buffer.from(callbackData(payment), 'base64').toString());
    forged.signature = 'AAAA';

    const res = await request(app).get(`/api/v1/payments/esewa/callback?data=${Buffer.from(JSON.stringify(forged)).toString('base64')}`);

    expectError(res, 400);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('GET /payments/khalti/callback', () => {
  const original = { ...config.payment.khalti };
  beforeEach(() => Object.assign(config.payment.khalti, { secretKey: 'test-khalti-secret' }));
  afterEach(() => Object.assign(config.payment.khalti, original));

  test('lookup decides: the redirect says Completed but lookup says User canceled', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(respond(200, { pidx: 'PIDX1', payment_url: 'https://test-pay.khalti.com/?pidx=PIDX1', expires_in: 1800 }));
    const { payment, redirect } = (await as(customer).initiate({ method: 'khalti' })).body.data;
    expect(redirect.url).toBe('https://test-pay.khalti.com/?pidx=PIDX1');
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(respond(400, { pidx: 'PIDX1', status: 'User canceled', total_amount: 0, transaction_id: null }));

    const res = await request(app).get(`/api/v1/payments/khalti/callback?pidx=PIDX1&status=Completed&purchase_order_id=${payment.transactionId}`);

    expect(res.headers.location).toContain('outcome=cancelled');
    expect((await Payment.findById(payment._id)).status).toBe('cancelled');
    expect((await Booking.findById(booking._id)).status).toBe('expired');
  });

  test('Completed with the right amount confirms the booking', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(respond(200, { pidx: 'PIDX2', payment_url: 'https://test-pay.khalti.com/?pidx=PIDX2' }));
    const { payment } = (await as(customer).initiate({ method: 'khalti' })).body.data;
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(respond(200, {
      pidx: 'PIDX2', status: 'Completed', total_amount: Math.round(payment.amount * 100), transaction_id: 'KTX1', fee: 0, refunded: false,
    }));

    const res = await request(app).get('/api/v1/payments/khalti/callback?pidx=PIDX2&status=Completed');

    expect(res.headers.location).toContain('outcome=confirmed');
    expect((await Booking.findById(booking._id)).status).toBe('confirmed');
  });

  test('an unknown pidx is 404', async () => {
    expectError(await request(app).get('/api/v1/payments/khalti/callback?pidx=NOPE'), 404);
  });
});

// =====================================================================
// Reads
// =====================================================================
describe('GET /payments/me and /payments/:id', () => {
  test('the owner sees their payments; others get 404; admins can read', async () => {
    const { payment } = (await as(customer).initiate()).body.data;

    expect((await as(customer).get('/me')).body.data.map((p) => p._id)).toEqual([payment._id]);
    expect((await as(other).get('/me')).body.data).toEqual([]);
    expect((await as(customer).get(`/${payment._id}`)).status).toBe(200);
    expectError(await as(other).get(`/${payment._id}`), 404);
    expect((await as(admin).get(`/${payment._id}`)).status).toBe(200);
  });
});
