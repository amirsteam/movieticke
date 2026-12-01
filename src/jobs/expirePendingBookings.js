const defineJob = require('./defineJob');
const config = require('../config');
const Booking = require('../models/Booking.model');
const BookingService = require('../services/BookingService');

/**
 * Pending bookings past their payment deadline → expired, seats released.
 * Schedule: every minute. Idempotent (BookingService.expireBooking only acts on pending).
 */
module.exports = defineJob('expirePendingBookings', async () => {
  const due = await Booking.find({ status: 'pending', expiresAt: { $lte: new Date() } })
    .sort({ expiresAt: 1 })
    .limit(config.jobs.batchSize);

  let expired = 0;
  for (const booking of due) {
    const result = await BookingService.expireBooking(booking);
    if (result && result.status === 'expired') expired += 1;
  }
  return { found: due.length, expired };
});
