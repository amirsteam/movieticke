const defineJob = require('./defineJob');
const Movie = require('../models/Movie.model');

/**
 * coming_soon movies whose release date has passed → now_showing.
 * (Saving such a movie does this too; this catches the ones nobody edits.)
 * Schedule: daily. Idempotent.
 */
module.exports = defineJob('promoteReleasedMovies', async () => {
  const result = await Movie.updateMany(
    { status: 'coming_soon', releaseDate: { $lte: new Date() } },
    { $set: { status: 'now_showing' } }
  );
  return { promoted: result.modifiedCount };
});
