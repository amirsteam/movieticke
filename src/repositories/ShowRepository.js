const BaseRepository = require('./BaseRepository');
const Show = require('../models/Show.model');
const Hall = require('../models/Hall.model');

/** Show statuses that still occupy the hall (everything except cancelled). */
const OCCUPYING = { $ne: 'cancelled' };

/**
 * Show Repository
 */
class ShowRepository extends BaseRepository {
  constructor() {
    super(Show);
  }

  /**
   * Active, non-cancelled shows in `hallId` whose [startTime, endTime) overlaps
   * [start, end). Back-to-back shows (one ends exactly when the next starts) don't overlap.
   * @param {Object} params
   * @param {string} params.hallId
   * @param {Date} params.start
   * @param {Date} params.end
   * @param {string} [params.excludeId] - the show being moved
   * @param {import('mongoose').ClientSession} [params.session]
   * @returns {Promise<Array<{_id, startTime, endTime}>>}
   */
  async findOverlapping({ hallId, start, end, excludeId, session }) {
    const criteria = {
      hall: hallId,
      status: OCCUPYING,
      startTime: { $lt: end },
      endTime: { $gt: start },
    };
    if (excludeId) criteria._id = { $ne: excludeId };
    return this.model.find(criteria).select('startTime endTime').session(session || null).lean();
  }

  /**
   * Write to the hall inside a scheduling transaction so that concurrent schedulers
   * for the same hall conflict (see Hall.scheduleVersion).
   */
  async claimHallSchedule(hallId, session) {
    await Hall.updateOne({ _id: hallId }, { $inc: { scheduleVersion: 1 } }, { session });
  }

  /**
   * Insert shows inside a transaction (runs validation and the counter hooks)
   * @param {Object[]} docs
   * @param {import('mongoose').ClientSession} session
   */
  async createMany(docs, session) {
    return this.model.create(docs, { session, ordered: true });
  }
}

module.exports = new ShowRepository();
