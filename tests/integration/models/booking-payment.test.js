const { Types } = require('mongoose');
const Booking = require('../../../src/models/Booking.model');
const Payment = require('../../../src/models/Payment.model');

/** Milestone 1, scope items 5, 6 and 9. */

const bookingData = (overrides = {}) => ({
  user: new Types.ObjectId(),
  show: new Types.ObjectId(),
  seats: [{ seatLabel: 'A1', type: 'regular', price: 400 }],
  totalSeats: 1,
  pricing: { subtotal: 400, total: 400 },
  ...overrides,
});

const paymentData = (overrides = {}) => ({
  user: new Types.ObjectId(),
  amount: 400,
  paymentMethod: 'esewa',
  ...overrides,
});

describe('generated identifiers (item 5)', () => {
  test('Booking.create generates a bookingNumber before validation', async () => {
    const booking = await Booking.create(bookingData());

    expect(booking.bookingNumber).toMatch(/^BKG-\d{8}-[A-Z0-9]{6}$/);
  });

  test('a supplied bookingNumber is kept', async () => {
    const booking = await Booking.create(bookingData({ bookingNumber: 'BKG-20260101-ABC123' }));

    expect(booking.bookingNumber).toBe('BKG-20260101-ABC123');
  });

  test('bookingNumbers are unique across many bookings', async () => {
    const bookings = await Promise.all(Array.from({ length: 50 }, () => Booking.create(bookingData())));

    expect(new Set(bookings.map((b) => b.bookingNumber)).size).toBe(50);
  });

  test('Payment.create generates a transactionId before validation', async () => {
    const payment = await Payment.create(paymentData());

    expect(payment.transactionId).toMatch(/^TXN-\d{8}-[A-Z0-9]{10}$/);
  });
});

describe('booking expiry (item 6)', () => {
  test('the bookings collection has no TTL index', async () => {
    await Booking.init();
    const indexes = await Booking.collection.indexes();

    expect(indexes.filter((i) => i.expireAfterSeconds !== undefined)).toEqual([]);
  });

  test('a pending booking gets a 10-minute expiresAt that stays queryable after it passes', async () => {
    const booking = await Booking.create(bookingData());
    const minutes = (booking.expiresAt.getTime() - Date.now()) / 60000;
    expect(minutes).toBeGreaterThan(9);
    expect(minutes).toBeLessThanOrEqual(10);

    await Booking.updateOne({ _id: booking._id }, { expiresAt: new Date(Date.now() - 60000) });
    expect(await Booking.findById(booking._id)).not.toBeNull();
  });
});

describe('Booking virtuals (item 9)', () => {
  test('a confirmed booking without showDetails serializes and is not cancellable', async () => {
    const booking = await Booking.create(bookingData({ status: 'confirmed' }));

    expect(() => booking.toJSON()).not.toThrow();
    expect(booking.isCancellable).toBe(false);
    expect(booking.isPast).toBe(false);
  });

  test('a partially selected booking serializes', async () => {
    const created = await Booking.create(bookingData({ status: 'confirmed' }));

    const partial = await Booking.findById(created._id).select('status');

    expect(() => partial.toJSON()).not.toThrow();
  });

  test('isCancellable is true until 2 hours before the show', async () => {
    const soon = new Date(Date.now() + 60 * 60 * 1000);
    const later = new Date(Date.now() + 5 * 60 * 60 * 1000);

    const tooLate = await Booking.create(bookingData({ status: 'confirmed', showDetails: { showTime: soon } }));
    const inTime = await Booking.create(bookingData({ status: 'confirmed', showDetails: { showTime: later } }));

    expect(tooLate.isCancellable).toBe(false);
    expect(inTime.isCancellable).toBe(true);
  });
});
