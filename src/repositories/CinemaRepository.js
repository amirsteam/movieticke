const BaseRepository = require('./BaseRepository');
const Cinema = require('../models/Cinema.model');
const Show = require('../models/Show.model');

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isObjectIdString = (value) => /^[0-9a-f]{24}$/i.test(String(value));

/**
 * Cinema Repository
 */
class CinemaRepository extends BaseRepository {
  constructor() {
    super(Cinema);
  }

  /**
   * @param {string} idOrSlug
   * @param {{includeInactive?: boolean, select?: string, populate?: Object}} [options]
   * @returns {Promise<Cinema|null>}
   */
  async findByIdOrSlug(idOrSlug, options = {}) {
    const criteria = isObjectIdString(idOrSlug)
      ? { _id: idOrSlug }
      : { slug: String(idOrSlug).toLowerCase() };
    return this.findOne(criteria, options);
  }

  /** Slugs (of any cinema) equal to `base` or `base-<n>` */
  async findSlugsLike(base) {
    const cinemas = await this.model
      .find({ slug: new RegExp(`^${escapeRegex(base)}(-\\d+)?$`) }, { slug: 1 })
      .setOptions({ includeInactive: true })
      .lean();
    return cinemas.map((c) => c.slug);
  }

  /**
   * Cinemas within `radiusKm` of a point, nearest first, one page plus the total.
   * Uses $geoNear (an aggregation), so the soft-delete filter is applied explicitly.
   *
   * @param {Object} params
   * @param {[number, number]} params.point - [longitude, latitude]
   * @param {number} params.radiusKm
   * @param {Object} params.criteria - extra filters (city, facilities, ...)
   * @param {number} params.page
   * @param {number} params.limit
   * @param {boolean} [params.includeInactive]
   * @param {Object} [params.project] - $project stage spec (e.g. { manager: 0 })
   * @returns {Promise<{data: Object[], total: number}>} raw documents with `distance` (meters)
   */
  async findNear({ point, radiusKm, criteria, page, limit, includeInactive, project }) {
    const query = includeInactive ? criteria : { ...criteria, isActive: { $ne: false } };
    const [result] = await this.model.aggregate([
      {
        $geoNear: {
          near: { type: 'Point', coordinates: point },
          key: 'location.coordinates',
          distanceField: 'distance',
          maxDistance: radiusKm * 1000,
          spherical: true,
          query,
        },
      },
      ...(project ? [{ $project: project }] : []),
      {
        $facet: {
          data: [{ $skip: (page - 1) * limit }, { $limit: limit }],
          total: [{ $count: 'count' }],
        },
      },
    ]);
    return { data: result.data, total: result.total[0] ? result.total[0].count : 0 };
  }

  /**
   * Number of active, not-yet-started, not-cancelled shows in a cinema
   * @param {string} cinemaId
   */
  async countFutureShows(cinemaId) {
    return Show.countDocuments({
      cinema: cinemaId,
      startTime: { $gt: new Date() },
      status: { $nin: ['cancelled', 'completed'] },
    });
  }
}

module.exports = new CinemaRepository();
