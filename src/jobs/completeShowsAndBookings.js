const defineJob = require('./defineJob');
const Show = require('../models/Show.model');
const Booking = require('../models/Booking.model');

/**
 * Shows past endTime → completed (cancelled ones stay cancelled). Confirmed bookings of
 * completed shows → completed when checked in, otherwise no_show.
 * Schedule: hourly. Idempotent.
 */
module.exports = defineJob('completeShowsAndBookings', async () => {
  const now = new Date();

  const shows = await Show.updateMany(
    { endTime: { $lte: now }, status: { $nin: ['completed', 'cancelled'] } },
    { $set: { status: 'completed' } }
  );

  // Candidates: confirmed bookings whose show has started; keep those whose show completed
  const showIds = await Booking.distinct('show', {
    status: 'confirmed',
    'showDetails.showTime': { $lte: now },
  });
  const completedShows = showIds.length
    ? await Show.find({ _id: { $in: showIds }, status: 'completed' })
      .setOptions({ includeInactive: true })
      .distinct('_id')
    : [];

  const [attended, noShows] = completedShows.length
    ? await Promise.all([
      Booking.updateMany(
        { status: 'confirmed', show: { $in: completedShows }, checkedIn: true },
        { $set: { status: 'completed' } }
      ),
      Booking.updateMany(
        { status: 'confirmed', show: { $in: completedShows }, checkedIn: { $ne: true } },
        { $set: { status: 'no_show' } }
      ),
    ])
    : [{ modifiedCount: 0 }, { modifiedCount: 0 }];

  return {
    showsCompleted: shows.modifiedCount,
    bookingsCompleted: attended.modifiedCount,
    noShows: noShows.modifiedCount,
  };
});
