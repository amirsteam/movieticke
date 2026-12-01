const BaseRepository = require('./BaseRepository');
const Booking = require('../models/Booking.model');

/**
 * Booking Repository
 */
class BookingRepository extends BaseRepository {
  constructor() {
    super(Booking);
  }

  /** The user's pending booking for a show, if any (at most one, by index) */
  async findPending(userId, showId) {
    return this.findOne({ user: userId, show: showId, status: 'pending' });
  }

  /**
   * Move a booking from one status to another only if it is still in `from`.
   * @returns {Promise<Booking|null>} the updated booking, or null if it wasn't in `from`
   */
  async transition(bookingId, from, to, extra = {}) {
    return this.model.findOneAndUpdate(
      { _id: bookingId, status: from },
      { $set: { status: to, ...extra } },
      { new: true }
    );
  }
}

module.exports = new BookingRepository();
