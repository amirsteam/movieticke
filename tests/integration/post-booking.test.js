const request = require('supertest');
const jwt = require('jsonwebtoken');
const createApp = require('../../src/app');
const config = require('../../src/config');
const Show = require('../../src/models/Show.model');
const Booking = require('../../src/models/Booking.model');
const Payment = require('../../src/models/Payment.model');
const AuditLog = require('../../src/models/AuditLog.model');
const ShowService = require('../../src/services/ShowService');
const { gateways } = require('../../src/services/payments');
const {
  createUser,
  createMovie,
  createCinema,
  createHall,
  authHeader,
  expectError,
  mail,
} = require('../helpers');

/** Cancellation, refunds, tickets and check-in (Milestone 9) */

const app = createApp();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

let admin;
let manager;
let cinema;
let movie;

beforeEach(async () => {
  gateways.mock.clear();
  mail.clear();
  admin = await createUser({ role: 'admin' });
  manager = await createUser({ role: 'cinema_manager' });
  cinema = await createCinema({ manager: manager._id });
  movie = await createMovie({ duration: 90 });
});

const api = (user) => ({
  post: (path, body) => request(app).post(`/api/v1${path}`).set(authHeader(user)).send(body),
  patch: (path, body) => request(app).patch(`/api/v1${path}`).set(authHeader(user)).send(body),
  get: (path) => request(app).get(`/api/v1${path}`).set(authHeader(user)),
});

/** A show `hoursAhead` from now in a fresh hall of `cinema` */
const scheduleShow = async (hoursAhead) => {
  const hall = await createHall(cinema._id, { rows: 1, columns: 4, basePrice: 400 });
  return ShowService.createShow(
    { actor: admin },
    { movie: movie._id, hall: hall._id, startTime: new Date(Date.now() + hoursAhead * HOUR), showType: '2d' }
  );
};

/** A paid, confirmed booking for `seatLabels` (end to end through the API) */
const confirmedBooking = async ({ show, hoursAhead = 48, seatLabels = ['A1', 'A2'], customer } = {}) => {
  const theShow = show || (await scheduleShow(hoursAhead));
  const buyer = customer || (await createUser());
  await api(buyer).post('/bookings/lock-seats', { showId: theShow._id, seatLabels });
  const { booking } = (await api(buyer).post('/bookings', { showId: theShow._id, seatLabels })).body.data;
  const { payment } = (await api(buyer).post('/payments/initiate', { bookingId: booking._id, method: 'mock' })).body.data;
  const verified = await api(buyer).post('/payments/verify', { transactionId: payment.transactionId });
  expect(verified.body.data.outcome).toBe('confirmed');
  return { show: theShow, customer: buyer, booking: verified.body.data.booking, payment: verified.body.data.payment };
};

const cancel = (user, bookingId, body = {}) => api(user).patch(`/bookings/${bookingId}/cancel`, body);

// =====================================================================
// Customer cancellation
// =====================================================================
describe('PATCH /bookings/:id/cancel', () => {
  test.each([
    [48, 100, 'refunded'],
    [12, 50, 'partial_refund'],
    [3, 25, 'partial_refund'],
  ])('%i hours before the show refunds %i%%', async (hours, percent, paymentStatus) => {
    const { customer, booking, payment, show } = await confirmedBooking({ hoursAhead: hours });
    const expected = Math.round(booking.pricing.total * percent) / 100;

    const res = await cancel(customer, booking._id, { reason: 'Plans changed' });

    expect(res.status).toBe(200);
    expect(res.body.data.booking).toMatchObject({
      status: 'refunded',
      cancellation: { refundAmount: expected, refundStatus: 'processed', reason: 'Plans changed', cancelledBy: customer._id.toString() },
    });
    expect(await Payment.findById(payment._id).lean()).toMatchObject({
      status: paymentStatus,
      refund: { amount: expected, status: 'completed' },
    });
    expect(await Show.findById(show._id).lean()).toMatchObject({
      bookedSeats: 0, availableSeats: 4, totalBookings: 0, revenue: 0,
    });
    const seats = (await Show.findById(show._id).lean()).seats;
    expect(seats.every((s) => s.status === 'available' && !s.bookedBy)).toBe(true);
  });

  test('refused inside the cutoff', async () => {
    const { customer, booking } = await confirmedBooking({ hoursAhead: 1 });

    const res = await cancel(customer, booking._id);

    expectError(res, 409);
    expect(res.body.message).toMatch(/2 hours before the show/);
    expect((await Booking.findById(booking._id)).status).toBe('confirmed');
  });

  test('a window with no refund cancels without refunding', async () => {
    const original = config.booking.refundPolicy;
    config.booking.refundPolicy = [{ hours: 24, percent: 100 }];
    try {
      const { customer, booking, payment } = await confirmedBooking({ hoursAhead: 12 });

      const res = await cancel(customer, booking._id);

      expect(res.body.data.booking).toMatchObject({ status: 'cancelled', cancellation: { refundAmount: 0 } });
      expect(res.body.data.booking.cancellation.refundStatus).toBeUndefined();
      expect((await Payment.findById(payment._id)).status).toBe('success');
    } finally {
      config.booking.refundPolicy = original;
    }
  });

  test('only the owner, only once, only confirmed bookings', async () => {
    const { customer, booking } = await confirmedBooking();
    const stranger = await createUser();

    expectError(await cancel(stranger, booking._id), 404);
    expect((await cancel(customer, booking._id)).status).toBe(200);
    expectError(await cancel(customer, booking._id), 409);

    const show = await scheduleShow(48);
    await api(customer).post('/bookings/lock-seats', { showId: show._id, seatLabels: ['A3'] });
    const pending = (await api(customer).post('/bookings', { showId: show._id, seatLabels: ['A3'] })).body.data.booking;
    expectError(await cancel(customer, pending._id), 409);
  });

  test('a freed seat can be booked again', async () => {
    const { customer, booking, show } = await confirmedBooking({ seatLabels: ['A1'] });
    await cancel(customer, booking._id);

    const again = await confirmedBooking({ show, seatLabels: ['A1'] });

    expect(again.booking.status).toBe('confirmed');
  });
});

// =====================================================================
// Refunds: manual fallback and admin processing
// =====================================================================
describe('manual refunds', () => {
  test('without a gateway refund API the refund stays pending until an admin processes it', async () => {
    const { customer, booking, payment } = await confirmedBooking();
    jest.spyOn(gateways.mock, 'refund').mockRejectedValue(new Error('not supported'));

    const res = await cancel(customer, booking._id);

    expect(res.body.data.booking).toMatchObject({ status: 'cancelled', cancellation: { refundStatus: 'pending' } });
    const pending = await api(admin).get('/admin/refunds');
    expect(pending.body.data.map((p) => p._id)).toEqual([payment._id]);
    expect(pending.body.data[0]).toMatchObject({ refund: { status: 'pending', amount: booking.pricing.total } });

    const processed = await api(admin).patch(`/admin/refunds/${payment._id}`, { reference: 'ESEWA-RF-123' });

    expect(processed.status).toBe(200);
    expect(processed.body.data.payment).toMatchObject({
      status: 'refunded',
      refund: { status: 'completed', refundTransactionId: 'ESEWA-RF-123' },
    });
    expect((await Booking.findById(booking._id)).status).toBe('refunded');
    expect((await api(admin).get('/admin/refunds')).body.data).toEqual([]);
    expect((await api(admin).get('/admin/refunds?status=completed')).body.data).toHaveLength(1);
    expectError(await api(admin).patch(`/admin/refunds/${payment._id}`, { reference: 'again' }), 409);
    expect(await AuditLog.countDocuments({ action: 'refund.process' })).toBe(1);
  });

  test('late payments flagged requiresRefund are listed and can be processed', async () => {
    const customer = await createUser();
    const show = await scheduleShow(48);
    await api(customer).post('/bookings/lock-seats', { showId: show._id, seatLabels: ['A1'] });
    const { booking } = (await api(customer).post('/bookings', { showId: show._id, seatLabels: ['A1'] })).body.data;
    const { payment } = (await api(customer).post('/payments/initiate', { bookingId: booking._id, method: 'mock' })).body.data;
    // The customer drops the seats (booking expires), then the payment completes anyway
    await request(app).delete('/api/v1/bookings/lock-seats').set(authHeader(customer)).send({ showId: show._id });
    const late = await api(customer).post('/payments/verify', { transactionId: payment.transactionId });
    expect(late.body.data.outcome).toBe('late');

    const listed = await api(admin).get('/admin/refunds');
    expect(listed.body.data.map((p) => p._id)).toEqual([payment._id]);

    const res = await api(admin).patch(`/admin/refunds/${payment._id}`, { reference: 'BANK-77', amount: 100 });
    expect(res.body.data.payment).toMatchObject({ status: 'partial_refund', requiresRefund: false, refund: { amount: 100 } });
  });

  test('refund administration is admin-only; nothing due is 409', async () => {
    const { payment } = await confirmedBooking();

    expectError(await api(manager).get('/admin/refunds'), 403);
    expectError(await api(admin).patch(`/admin/refunds/${payment._id}`, { reference: 'x' }), 409);
    expectError(await api(admin).patch(`/admin/refunds/${payment._id}`, {}), 422);
  });
});

// =====================================================================
// Show cancellation cascade
// =====================================================================
describe('cancelling a show', () => {
  test('refunds every confirmed booking in full, expires pending ones, emails customers', async () => {
    const show = await scheduleShow(48);
    const first = await confirmedBooking({ show, seatLabels: ['A1'] });
    const second = await confirmedBooking({ show, seatLabels: ['A2', 'A3'] });
    const waiting = await createUser();
    await api(waiting).post('/bookings/lock-seats', { showId: show._id, seatLabels: ['A4'] });
    const pending = (await api(waiting).post('/bookings', { showId: show._id, seatLabels: ['A4'] })).body.data.booking;
    mail.clear();

    const res = await api(manager).patch(`/shows/${show._id}/cancel`, { reason: 'Power outage' });

    expect(res.status).toBe(200);
    for (const { booking } of [first, second]) {
      const stored = await Booking.findById(booking._id).lean();
      expect(stored).toMatchObject({ status: 'refunded', cancellation: { refundAmount: booking.pricing.total, reason: 'Show cancelled: Power outage' } });
    }
    expect((await Booking.findById(pending._id)).status).toBe('expired');
    expect(await Show.findById(show._id).lean()).toMatchObject({ status: 'cancelled', bookedSeats: 0, lockedSeats: 0, availableSeats: 4 });
    expect(mail.sentTo(first.customer.email).map((m) => m.subject)).toEqual([expect.stringMatching(/^Show cancelled/)]);
    expect(mail.sentTo(second.customer.email)).toHaveLength(1);
    expect(mail.sentTo(waiting.email)).toHaveLength(0);

    // Repeating the cancel re-runs the cascade with nothing left to do
    expect((await api(manager).patch(`/shows/${show._id}/cancel`, {})).status).toBe(200);
    expect(mail.sentTo(first.customer.email)).toHaveLength(1);
  });
});

// =====================================================================
// Tickets and check-in
// =====================================================================
describe('GET /bookings/:id/ticket', () => {
  test('the owner gets ticket details, a signed token and a QR code', async () => {
    const { customer, booking } = await confirmedBooking();

    const res = await api(customer).get(`/bookings/${booking._id}/ticket`);

    expect(res.status).toBe(200);
    expect(res.body.data.ticket).toMatchObject({
      bookingNumber: booking.bookingNumber,
      status: 'confirmed',
      seats: [{ seatLabel: 'A1', type: 'regular' }, { seatLabel: 'A2', type: 'regular' }],
      checkedIn: false,
    });
    expect(res.body.data.qrCode).toMatch(/^data:image\/png;base64,/);
    const claims = jwt.decode(res.body.data.token);
    expect(claims).toMatchObject({ typ: 'ticket', b: booking._id });
    expect(Object.keys(claims).sort()).toEqual(['b', 'exp', 'iat', 's', 'typ']); // no personal data
  });

  test('not for other users, unconfirmed or cancelled bookings', async () => {
    const { customer, booking } = await confirmedBooking();
    const stranger = await createUser();

    expectError(await api(stranger).get(`/bookings/${booking._id}/ticket`), 404);
    await cancel(customer, booking._id);
    expectError(await api(customer).get(`/bookings/${booking._id}/ticket`), 409);
  });

  test('the booking-confirmed email is sent on payment', async () => {
    const { customer, booking } = await confirmedBooking();

    const [message] = mail.sentTo(customer.email).filter((m) => m.subject.startsWith('Your tickets'));
    expect(message.text).toContain(booking.bookingNumber);
    expect(message.text).toContain('Seats: A1, A2');
  });
});

describe('POST /bookings/check-in', () => {
  /** A confirmed booking for a show starting in 45 minutes (inside the check-in window) */
  const soon = async () => {
    const result = await confirmedBooking({ hoursAhead: 0.75 });
    const { token } = (await api(result.customer).get(`/bookings/${result.booking._id}/ticket`)).body.data;
    return { ...result, token };
  };
  const checkIn = (user, token) => api(user).post('/bookings/check-in', { token });

  test('the cinema manager checks a ticket in once; a second scan is 409', async () => {
    const { token, booking } = await soon();

    const first = await checkIn(manager, token);
    const second = await checkIn(manager, token);

    expect(first.status).toBe(200);
    expect(first.body.data.checkIn).toMatchObject({ bookingNumber: booking.bookingNumber, seats: ['A1', 'A2'] });
    expectError(second, 409);
    expect(second.body.message).toMatch(/already checked in/);
    expect(await Booking.findById(booking._id)).toMatchObject({ checkedIn: true });
    expect(await AuditLog.countDocuments({ action: 'booking.check_in' })).toBe(1);
  });

  test('simultaneous scans: exactly one succeeds', async () => {
    const { token } = await soon();

    const results = await Promise.all([1, 2, 3].map(() => checkIn(admin, token)));

    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  });

  test('a manager of another cinema gets 403; customers 403', async () => {
    const { token, customer } = await soon();
    const otherManager = await createUser({ role: 'cinema_manager' });
    await createCinema({ manager: otherManager._id });

    expectError(await checkIn(otherManager, token), 403);
    expectError(await checkIn(customer, token), 403);
  });

  test('tampered, foreign-signed and expired tokens are rejected', async () => {
    const { token, booking } = await soon();
    const [header, payload, signature] = token.split('.');
    const edited = JSON.parse(Buffer.from(payload, 'base64url').toString());
    edited.b = '64b000000000000000000000';
    const tampered = `${header}.${Buffer.from(JSON.stringify(edited)).toString('base64url')}.${signature}`;
    const foreign = jwt.sign({ typ: 'ticket', b: booking._id, s: edited.s }, config.jwt.secret);
    const expired = jwt.sign({ typ: 'ticket', b: booking._id, s: edited.s, exp: Math.floor(Date.now() / 1000) - 60 }, config.tickets.secret);

    for (const bad of [tampered, foreign, expired, 'not-a-token']) {
      expectError(await checkIn(manager, bad), 400);
    }
    expect((await checkIn(manager, expired)).body.message).toMatch(/expired/);
  });

  test('outside the check-in window, or for a cancelled booking, is 409', async () => {
    const early = await confirmedBooking({ hoursAhead: 5 });
    const { token } = (await api(early.customer).get(`/bookings/${early.booking._id}/ticket`)).body.data;

    const res = await checkIn(manager, token);
    expectError(res, 409);
    expect(res.body.message).toMatch(/opens at/);

    await cancel(early.customer, early.booking._id);
    expectError(await checkIn(manager, token), 409);
  });
});
