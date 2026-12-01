const MovieRepository = require('../repositories/MovieRepository');
const AuditService = require('./AuditService');
const { STATUS_TRANSITIONS } = require('../models/Movie.model');
const { slugify } = require('../utils/slug');
const { withUniqueSlug } = require('../utils/uniqueSlug');
const { SORTS } = require('../validators/movie.validator');
const { ConflictError, ForbiddenError, NotFoundError } = require('../utils/errors');

/**
 * Movie catalogue: public browsing and admin management.
 *
 * Public reads only see active movies. Admins (viewer.role === 'admin') may list
 * inactive ones with includeInactive and fetch any movie by id or slug.
 */
class MovieService {
  // =====================================
  // Public
  // =====================================

  /**
   * @param {Object} query - validated list query
   * @param {Object|null} viewer - req.user or null
   */
  async listMovies({ page, limit, status, genre, language, rating, q, sort, includeInactive }, viewer) {
    if (includeInactive && !this.isAdmin(viewer)) {
      throw new ForbiddenError('Only admins can list inactive movies');
    }

    const criteria = {};
    if (status) criteria.status = status;
    else criteria.status = { $ne: 'archived' };
    if (genre) criteria.genre = genre;
    if (language) criteria.language = language;
    if (rating) criteria.rating = rating;

    const options = { page, limit, includeInactive };
    if (q) {
      criteria.$text = { $search: q };
      options.select = { score: { $meta: 'textScore' } };
      options.sort = sort ? SORTS[sort] : { score: { $meta: 'textScore' } };
    } else {
      options.sort = SORTS[sort || '-releaseDate'];
    }

    return MovieRepository.paginate(criteria, options);
  }

  /** Featured movies that are showing or coming soon, most popular first */
  async listFeatured({ page, limit }) {
    return MovieRepository.paginate(
      { isFeatured: true, status: { $in: ['now_showing', 'coming_soon'] } },
      { page, limit, sort: { popularity: -1, releaseDate: -1 } }
    );
  }

  /** Movies now showing, most popular first */
  async listNowShowing({ page, limit }) {
    return MovieRepository.paginate(
      { status: 'now_showing' },
      { page, limit, sort: { popularity: -1, releaseDate: -1 } }
    );
  }

  /** Movies coming soon, soonest release first */
  async listComingSoon({ page, limit }) {
    return MovieRepository.paginate(
      { status: 'coming_soon' },
      { page, limit, sort: { releaseDate: 1 } }
    );
  }

  /**
   * One movie by id or slug. Inactive movies are visible to admins only.
   */
  async getMovie(idOrSlug, viewer) {
    const movie = await MovieRepository.findByIdOrSlug(idOrSlug, {
      includeInactive: this.isAdmin(viewer),
    });
    if (!movie) throw new NotFoundError('Movie not found');
    return movie;
  }

  // =====================================
  // Admin
  // =====================================

  /**
   * Create a movie with a readable unique slug (title, title-2, title-3, ...)
   */
  async createMovie(context, data) {
    const movie = await this.withUniqueSlug(data.title, (slug) =>
      MovieRepository.create({ ...data, slug })
    );
    await AuditService.record(context, 'movie.create', { type: 'Movie', id: movie._id }, {
      title: movie.title,
      slug: movie.slug,
    });
    return movie;
  }

  /**
   * Update movie fields (not status: see changeStatus). The slug stays the same unless
   * `regenerateSlug` is true.
   */
  async updateMovie(context, movieId, { regenerateSlug, ...updates }) {
    const movie = await MovieRepository.findById(movieId, { includeInactive: true });
    const changedFields = Object.keys(updates).filter(
      (key) => JSON.stringify(movie.get(key)) !== JSON.stringify(updates[key])
    );
    movie.set(updates);

    const oldSlug = movie.slug;
    const saved = regenerateSlug
      ? await this.withUniqueSlug(movie.title, (slug) => {
        movie.slug = slug;
        return movie.save();
      }, oldSlug)
      : await movie.save();

    await AuditService.record(context, 'movie.update', { type: 'Movie', id: saved._id }, {
      fields: changedFields,
      ...(saved.slug !== oldSlug && { slug: { from: oldSlug, to: saved.slug } }),
    });
    return saved;
  }

  /**
   * Move along coming_soon → now_showing → ended → archived. Ending or archiving is
   * refused while the movie has future active shows.
   */
  async changeStatus(context, movieId, status) {
    const movie = await MovieRepository.findById(movieId, { includeInactive: true });
    const from = movie.status;
    if (from === status) return movie;

    if (!STATUS_TRANSITIONS[from].includes(status)) {
      throw new ConflictError(`Cannot change status from ${from} to ${status}`);
    }
    if (['ended', 'archived'].includes(status)) {
      await this.ensureNoFutureShows(movieId, `Cannot mark as ${status}`);
    }

    movie.status = status;
    const saved = await movie.save();
    await AuditService.record(context, 'movie.status_change', { type: 'Movie', id: movieId }, {
      status: { from, to: status },
    });
    return saved;
  }

  /**
   * Soft delete (isActive: false). Refused while the movie has future active shows.
   * Idempotent.
   */
  async deleteMovie(context, movieId) {
    const movie = await MovieRepository.findById(movieId, { includeInactive: true });
    if (!movie.isActive) return;

    await this.ensureNoFutureShows(movieId, 'Cannot delete');
    await MovieRepository.updateById(movieId, { isActive: false }, { includeInactive: true });
    await AuditService.record(context, 'movie.delete', { type: 'Movie', id: movieId }, {
      isActive: { from: true, to: false },
    });
  }

  // =====================================
  // Helpers
  // =====================================

  isAdmin(viewer) {
    return Boolean(viewer && viewer.role === 'admin');
  }

  async ensureNoFutureShows(movieId, action) {
    const count = await MovieRepository.countFutureShows(movieId);
    if (count > 0) {
      throw new ConflictError(`${action}: the movie has ${count} upcoming show(s)`);
    }
  }

  /**
   * Run `write(slug)` with the first free slug for `title` (see utils/uniqueSlug.js)
   * @param {string} title
   * @param {(slug: string) => Promise<any>} write
   * @param {string} [currentSlug] - this movie's own slug, which may be kept
   */
  async withUniqueSlug(title, write, currentSlug) {
    return withUniqueSlug({
      base: slugify(title, { fallback: 'movie' }),
      findTaken: (base) => MovieRepository.findSlugsLike(base),
      write,
      currentSlug,
    });
  }
}

module.exports = new MovieService();
