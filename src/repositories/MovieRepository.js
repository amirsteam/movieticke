const mongoose = require('mongoose');
const BaseRepository = require('./BaseRepository');
const Movie = require('../models/Movie.model');
const Show = require('../models/Show.model');

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Movie Repository
 */
class MovieRepository extends BaseRepository {
  constructor() {
    super(Movie);
  }

  /**
   * Find by ObjectId or slug
   * @param {string} idOrSlug
   * @param {{includeInactive?: boolean}} [options]
   * @returns {Promise<Movie|null>}
   */
  async findByIdOrSlug(idOrSlug, options = {}) {
    const criteria = mongoose.isValidObjectId(idOrSlug) && /^[0-9a-f]{24}$/i.test(idOrSlug)
      ? { _id: idOrSlug }
      : { slug: String(idOrSlug).toLowerCase() };
    return this.findOne(criteria, options);
  }

  /**
   * Slugs (of any movie, active or not) that are `base` or `base-<n>`
   * @param {string} base
   * @returns {Promise<string[]>}
   */
  async findSlugsLike(base) {
    const movies = await this.model
      .find({ slug: new RegExp(`^${escapeRegex(base)}(-\\d+)?$`) }, { slug: 1 })
      .setOptions({ includeInactive: true })
      .lean();
    return movies.map((m) => m.slug);
  }

  /**
   * Number of active, not-yet-started, not-cancelled shows of a movie
   * @param {string} movieId
   * @returns {Promise<number>}
   */
  async countFutureShows(movieId) {
    return Show.countDocuments({
      movie: movieId,
      startTime: { $gt: new Date() },
      status: { $nin: ['cancelled', 'completed'] },
    });
  }
}

module.exports = new MovieRepository();
