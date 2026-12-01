const CinemaRepository = require('../repositories/CinemaRepository');
const UserRepository = require('../repositories/UserRepository');
const AuditService = require('./AuditService');
const Cinema = require('../models/Cinema.model');
const { slugify } = require('../utils/slug');
const { withUniqueSlug } = require('../utils/uniqueSlug');
const {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} = require('../utils/errors');

/** Nested objects that PATCH merges field by field instead of replacing. */
const MERGED_OBJECTS = ['location', 'contact', 'operatingHours', 'pricing'];
/** Fields only an admin may set. */
const ADMIN_ONLY_FIELDS = ['manager', 'isFeatured'];
const HALL_SUMMARY = 'name hallNumber type capacity features basePrice pricing isMaintenance';

const toGeoPoint = (coordinates) => ({ type: 'Point', coordinates });

const isAdmin = (viewer) => Boolean(viewer && viewer.role === 'admin');
const isManagerOf = (viewer, cinema) =>
  Boolean(viewer && cinema.manager && cinema.manager.toString() === viewer._id.toString());

/**
 * Cinemas: public browsing (list, geo search, detail) and admin/manager management.
 * The `manager` field is only shown to admins and to that manager.
 */
class CinemaService {
  // =====================================
  // Public
  // =====================================

  async listCinemas(
    { page, limit, city, province, facilities, q, near, radius, includeInactive },
    viewer
  ) {
    if (includeInactive && !isAdmin(viewer)) {
      throw new ForbiddenError('Only admins can list inactive cinemas');
    }

    const criteria = {};
    if (city) criteria['location.city'] = city;
    if (province) criteria['location.province'] = province;
    if (facilities && facilities.length) criteria.facilities = { $all: facilities };
    const hideManager = !isAdmin(viewer);

    if (near) {
      const { data, total } = await CinemaRepository.findNear({
        point: near,
        radiusKm: radius,
        criteria,
        page,
        limit,
        includeInactive,
        project: hideManager ? { manager: 0 } : undefined,
      });
      return {
        data: data.map(({ distance, ...raw }) => ({
          ...Cinema.hydrate(raw).toJSON(),
          distanceKm: Math.round(distance / 10) / 100,
        })),
        pagination: this.pagination(page, limit, total),
      };
    }

    const options = { page, limit, includeInactive, sort: { name: 1 } };
    const select = hideManager ? { manager: 0 } : {};
    if (q) {
      criteria.$text = { $search: q };
      select.score = { $meta: 'textScore' };
      options.sort = { score: { $meta: 'textScore' } };
    }
    if (Object.keys(select).length) options.select = select;

    return CinemaRepository.paginate(criteria, options);
  }

  /**
   * A cinema by id or slug, with its active halls (summary, no seats). Inactive cinemas
   * are visible to admins only.
   */
  async getCinema(idOrSlug, viewer) {
    const cinema = await CinemaRepository.findByIdOrSlug(idOrSlug, {
      includeInactive: isAdmin(viewer),
      populate: { path: 'halls', select: HALL_SUMMARY, options: { sort: { hallNumber: 1 } } },
    });
    if (!cinema) throw new NotFoundError('Cinema not found');

    const json = cinema.toJSON();
    if (!isAdmin(viewer) && !isManagerOf(viewer, cinema)) delete json.manager;
    return json;
  }

  // =====================================
  // Admin / manager
  // =====================================

  async createCinema(context, { location, manager, ...data }) {
    if (manager) await this.ensureCinemaManager(manager);

    const doc = {
      ...data,
      ...(manager && { manager }),
      location: {
        ...location,
        coordinates: location.coordinates ? toGeoPoint(location.coordinates) : undefined,
      },
    };

    const cinema = await withUniqueSlug({
      base: slugify(`${data.name} ${location.city}`, { fallback: 'cinema' }),
      findTaken: (base) => CinemaRepository.findSlugsLike(base),
      write: (slug) => CinemaRepository.create({ ...doc, slug }),
    });

    await AuditService.record(context, 'cinema.create', { type: 'Cinema', id: cinema._id }, {
      name: cinema.name,
      slug: cinema.slug,
      ...(manager && { manager }),
    });
    return cinema;
  }

  /**
   * Update a cinema (admin, or its manager for everything except ADMIN_ONLY_FIELDS).
   * Nested objects are merged; `location.coordinates: null` removes the coordinates.
   */
  async updateCinema(context, cinemaId, { regenerateSlug, ...updates }) {
    const actorIsAdmin = isAdmin(context.actor);
    const forbidden = ADMIN_ONLY_FIELDS.filter((f) => f in updates);
    if (!actorIsAdmin && forbidden.length) {
      throw new ForbiddenError(`Only an admin can change: ${forbidden.join(', ')}`);
    }
    if (updates.manager) await this.ensureCinemaManager(updates.manager);

    const cinema = await CinemaRepository.findById(cinemaId, { includeInactive: actorIsAdmin });
    const changes = this.toPathUpdates(updates);
    cinema.set(changes);

    const oldSlug = cinema.slug;
    const saved = regenerateSlug
      ? await withUniqueSlug({
        base: slugify(`${cinema.name} ${cinema.location.city}`, { fallback: 'cinema' }),
        findTaken: (base) => CinemaRepository.findSlugsLike(base),
        currentSlug: oldSlug,
        write: (slug) => {
          cinema.slug = slug;
          return cinema.save();
        },
      })
      : await cinema.save();

    await AuditService.record(context, 'cinema.update', { type: 'Cinema', id: saved._id }, {
      fields: Object.keys(changes),
      ...(saved.slug !== oldSlug && { slug: { from: oldSlug, to: saved.slug } }),
    });
    return saved;
  }

  /**
   * Soft delete (admin only). Refused while the cinema has upcoming shows. Idempotent.
   */
  async deleteCinema(context, cinemaId) {
    const cinema = await CinemaRepository.findById(cinemaId, { includeInactive: true });
    if (!cinema.isActive) return;

    const upcoming = await CinemaRepository.countFutureShows(cinemaId);
    if (upcoming > 0) {
      throw new ConflictError(`Cannot delete: the cinema has ${upcoming} upcoming show(s)`);
    }
    await CinemaRepository.updateById(cinemaId, { isActive: false }, { includeInactive: true });
    await AuditService.record(context, 'cinema.delete', { type: 'Cinema', id: cinemaId }, {
      isActive: { from: true, to: false },
    });
  }

  // =====================================
  // Helpers
  // =====================================

  async ensureCinemaManager(userId) {
    const user = await UserRepository.findOne({ _id: userId, role: 'cinema_manager' });
    if (!user) {
      throw new ValidationError('Validation failed', [
        { field: 'manager', message: 'Manager must be an active user with role cinema_manager' },
      ]);
    }
  }

  /** { location: { city } } → { 'location.city': city }, so other nested fields survive */
  toPathUpdates(updates) {
    const paths = {};
    Object.entries(updates).forEach(([key, value]) => {
      if (MERGED_OBJECTS.includes(key) && value && typeof value === 'object') {
        Object.entries(value).forEach(([field, fieldValue]) => {
          if (key === 'location' && field === 'coordinates') {
            paths['location.coordinates'] = fieldValue ? toGeoPoint(fieldValue) : undefined;
          } else {
            paths[`${key}.${field}`] = fieldValue;
          }
        });
      } else {
        paths[key] = value;
      }
    });
    return paths;
  }

  pagination(page, limit, total) {
    const totalPages = Math.ceil(total / limit);
    return { page, limit, total, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 };
  }
}

module.exports = new CinemaService();
