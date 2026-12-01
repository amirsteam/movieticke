const BaseRepository = require('./BaseRepository');
const Hall = require('../models/Hall.model');
const Show = require('../models/Show.model');

const upcomingShowsQuery = (hallId) => ({
  hall: hallId,
  startTime: { $gt: new Date() },
  status: { $nin: ['cancelled', 'completed'] },
});

/**
 * Hall Repository
 *
 * Management reads use includeInactive (halls under maintenance are otherwise hidden
 * by the soft-delete plugin).
 */
class HallRepository extends BaseRepository {
  constructor() {
    super(Hall);
  }

  /**
   * A hall that belongs to `cinemaId`, any status
   * @returns {Promise<Hall|null>}
   */
  async findInCinema(cinemaId, hallId) {
    return this.findOne({ _id: hallId, cinema: cinemaId }, { includeInactive: true });
  }

  /**
   * Is `hallNumber` used by another hall (any status) of the cinema?
   */
  async hallNumberTaken(cinemaId, hallNumber, exceptHallId) {
    const criteria = { cinema: cinemaId, hallNumber };
    if (exceptHallId) criteria._id = { $ne: exceptHallId };
    return this.exists(criteria, { includeInactive: true });
  }

  /** Active upcoming shows in the hall */
  async countFutureShows(hallId) {
    return Show.countDocuments(upcomingShowsQuery(hallId));
  }

  /** Active upcoming shows in the hall that already have locked or booked seats */
  async countFutureShowsWithSeatsTaken(hallId) {
    return Show.countDocuments({
      ...upcomingShowsQuery(hallId),
      $or: [{ bookedSeats: { $gt: 0 } }, { lockedSeats: { $gt: 0 } }],
    });
  }
}

module.exports = new HallRepository();
