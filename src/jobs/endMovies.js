const defineJob = require('./defineJob');
const config = require('../config');
const Movie = require('../models/Movie.model');
const Show = require('../models/Show.model');

const DAY = 24 * 60 * 60 * 1000;

/**
 * now_showing movies with no upcoming shows → ended, when
 *   - their endDate has passed, or
 *   - without an endDate, their last show ended more than MOVIE_IDLE_DAYS ago
 *     (or, never shown, they were released more than MOVIE_IDLE_DAYS ago).
 * Schedule: daily. Idempotent.
 */
module.exports = defineJob('endMovies', async () => {
  const now = new Date();
  const idleSince = new Date(now.getTime() - config.jobs.movieIdleDays * DAY);
  const candidates = await Movie.find({ status: 'now_showing' })
    .setOptions({ includeInactive: true })
    .select('endDate releaseDate')
    .lean();

  let ended = 0;
  for (const movie of candidates) {
    const upcoming = await Show.countDocuments({
      movie: movie._id,
      startTime: { $gt: now },
      status: { $nin: ['cancelled', 'completed'] },
    }).setOptions({ includeInactive: true });
    if (upcoming > 0) continue;

    let due;
    if (movie.endDate) {
      due = movie.endDate <= now;
    } else {
      const last = await Show.findOne({ movie: movie._id, status: { $ne: 'cancelled' } })
        .setOptions({ includeInactive: true })
        .sort({ endTime: -1 })
        .select('endTime')
        .lean();
      due = (last ? last.endTime : movie.releaseDate) <= idleSince;
    }

    if (due) {
      const result = await Movie.updateOne({ _id: movie._id, status: 'now_showing' }, { $set: { status: 'ended' } });
      ended += result.modifiedCount;
    }
  }
  return { checked: candidates.length, ended };
});
