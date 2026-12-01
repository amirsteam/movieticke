const mongoose = require('mongoose');
const ShowRepository = require('../repositories/ShowRepository');
const MovieRepository = require('../repositories/MovieRepository');
const HallRepository = require('../repositories/HallRepository');
const CinemaRepository = require('../repositories/CinemaRepository');
const AuditService = require('./AuditService');
const Show = require('../models/Show.model');
const config = require('../config');
const logger = require('../utils/logger');
const {
  addMinutes,
  calendarDateFromString,
  nepalCalendarDate,
  nepalDateString,
  nepalParts,
  nepalTimeString,
} = require('../utils/time');
const {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} = require('../utils/errors');

/** Show types each hall type can project */
const HALL_SUPPORTS = {
  standard: ['2d'],
  '2d': ['2d'],
  '3d': ['2d', '3d'],
  imax: ['2d', '3d', 'imax'],
  '4dx': ['2d', '3d', '4dx'],
};
const LISTED_STATUSES = [...Show.BOOKABLE_STATUSES, 'sold_out'];
const POPULATE_SUMMARY = [
  { path: 'movie', select: 'title titleNepali slug poster duration rating language' },
  { path: 'cinema', select: 'name slug location.city location.address' },
  { path: 'hall', select: 'name hallNumber type' },
];
const PRICE_FIELDS = ['startTime', 'basePrice', 'pricing'];

const fieldError = (field, message) => new ValidationError('Validation failed', [{ field, message }]);
const plain = (value) => (value && typeof value.toObject === 'function' ? value.toObject() : value || {});

/**
 * Shows: scheduling (admin or the cinema's manager), public listings and seat maps.
 *
 * Scheduling runs in a transaction that first writes the hall (scheduleVersion), so two
 * concurrent schedulers for one hall cannot both insert overlapping shows: MongoDB
 * aborts one of them, and its retry sees the other's shows.
 */
class ShowService {
  // =====================================
  // Scheduling
  // =====================================

  async createShow(context, { startTime, ...data }) {
    const [show] = await this.schedule(context, { ...data, startTimes: [startTime] });
    return show;
  }

  /** Many start times for one movie and hall; all or nothing */
  async createShows(context, data) {
    return this.schedule(context, data);
  }

  async schedule(context, { movie: movieId, hall: hallId, startTimes, ...fields }) {
    const { movie, hall, cinema } = await this.loadSchedulingContext(movieId, hallId);
    this.ensureCanManage(context.actor, cinema);

    if (!HALL_SUPPORTS[hall.type].includes(fields.showType)) {
      throw fieldError(
        'showType',
        `A ${hall.type} hall can show: ${HALL_SUPPORTS[hall.type].join(', ')}`
      );
    }

    const minutes = movie.duration + config.shows.cleaningBufferMinutes;
    const intervals = startTimes
      .map((start) => ({ start: new Date(start), end: addMinutes(new Date(start), minutes) }))
      .sort((a, b) => a.start - b.start);

    if (intervals[0].start <= new Date()) {
      throw fieldError('startTime', 'Start time must be in the future');
    }
    for (let i = 1; i < intervals.length; i += 1) {
      if (intervals[i].start < intervals[i - 1].end) {
        throw new ConflictError(
          `Requested shows overlap: ${this.describe(intervals[i - 1].start)} and ${this.describe(intervals[i].start)}`
        );
      }
    }

    const docs = intervals.map(({ start, end }) =>
      this.buildShow({ movie, hall, cinema, start, end, fields })
    );

    const session = await mongoose.startSession();
    let created;
    try {
      await session.withTransaction(async () => {
        await ShowRepository.claimHallSchedule(hall._id, session);
        const existing = await ShowRepository.findOverlapping({
          hallId: hall._id,
          start: intervals[0].start,
          end: intervals[intervals.length - 1].end,
          session,
        });
        intervals.forEach(({ start, end }) => {
          const clash = existing.find((s) => s.startTime < end && s.endTime > start);
          if (clash) {
            throw new ConflictError(
              `The hall is busy from ${this.describe(clash.startTime)} to ${nepalTimeString(clash.endTime)} (show ${clash._id})`
            );
          }
        });
        created = await ShowRepository.createMany(docs, session);
      });
    } finally {
      await session.endSession();
    }

    await Promise.all(
      created.map((show) =>
        AuditService.record(context, 'show.create', { type: 'Show', id: show._id }, {
          movie: movie._id,
          hall: hall._id,
          startTime: show.startTime,
        })
      )
    );
    return created;
  }

  /**
   * Movie, hall and cinema for scheduling, with the reasons they can't be used
   */
  async loadSchedulingContext(movieId, hallId) {
    const movie = await MovieRepository.findOne({ _id: movieId }, { includeInactive: true });
    if (!movie) throw new NotFoundError('Movie not found');
    if (!movie.isActive) throw new ConflictError('The movie is inactive');
    if (['ended', 'archived'].includes(movie.status)) {
      throw new ConflictError(`The movie has ${movie.status === 'ended' ? 'ended' : 'been archived'}`);
    }

    const hall = await HallRepository.findOne({ _id: hallId }, { includeInactive: true });
    if (!hall) throw new NotFoundError('Hall not found');
    if (!hall.isActive) throw new ConflictError('The hall is inactive');
    if (hall.isMaintenance) throw new ConflictError('The hall is under maintenance');

    const cinema = await CinemaRepository.findOne({ _id: hall.cinema }, { includeInactive: true });
    if (!cinema || !cinema.isActive) throw new ConflictError('The cinema is inactive');

    return { movie, hall, cinema };
  }

  /** Show document: the hall's active seats and prices as a snapshot */
  buildShow({ movie, hall, cinema, start, end, fields }) {
    const { hour } = nepalParts(start);
    return {
      movie: movie._id,
      cinema: cinema._id,
      hall: hall._id,
      startTime: start,
      endTime: end,
      date: nepalCalendarDate(start),
      showType: fields.showType,
      language: fields.language || movie.language,
      subtitles: fields.subtitles || (movie.subtitles || []).filter((s) => s !== 'None'),
      basePrice: fields.basePrice !== undefined ? fields.basePrice : hall.basePrice,
      pricing: { ...plain(hall.pricing), ...(fields.pricing || {}) },
      status: fields.status || 'open_for_booking',
      isPremiere: Boolean(fields.isPremiere),
      isEarlyShow: hour < 10,
      isLateNightShow: hour >= 21,
      seats: hall.seatLayout.seats
        .filter((seat) => seat.isActive)
        .map((seat) => ({
          seatLabel: seat.seatLabel,
          row: seat.row,
          number: seat.number,
          type: seat.type,
          priceMultiplier: seat.priceMultiplier,
          status: 'available',
        })),
    };
  }

  // =====================================
  // Updates
  // =====================================

  /**
   * Change time, prices, language, subtitles, premiere flag, or open/pause sales.
   * Time and price changes are refused once any seat is locked or booked.
   */
  async updateShow(context, showId, updates) {
    const show = await this.loadManagedShow(context, showId);
    if (['cancelled', 'completed'].includes(show.status) || show.startTime <= new Date()) {
      throw new ConflictError('The show has started, completed or been cancelled');
    }

    const touchesPrice = PRICE_FIELDS.some((field) => field in updates);
    if (!touchesPrice) {
      show.set(updates);
      await show.save();
      await this.auditUpdate(context, show, updates);
      return show;
    }

    if (show.bookedSeats > 0 || show.lockedSeats > 0) {
      throw new ConflictError(
        `Cannot change the time or prices: ${show.bookedSeats} booked and ${show.lockedSeats} locked seat(s)`
      );
    }

    const changes = { ...updates };
    if (updates.pricing) changes.pricing = { ...plain(show.pricing), ...updates.pricing };
    if (updates.startTime) {
      const movie = await MovieRepository.findOne({ _id: show.movie }, { includeInactive: true });
      const start = new Date(updates.startTime);
      Object.assign(changes, {
        startTime: start,
        endTime: addMinutes(start, movie.duration + config.shows.cleaningBufferMinutes),
        date: nepalCalendarDate(start),
        isEarlyShow: nepalParts(start).hour < 10,
        isLateNightShow: nepalParts(start).hour >= 21,
      });
    }

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        if (changes.startTime) {
          await ShowRepository.claimHallSchedule(show.hall, session);
          const [clash] = await ShowRepository.findOverlapping({
            hallId: show.hall,
            start: changes.startTime,
            end: changes.endTime,
            excludeId: show._id,
            session,
          });
          if (clash) {
            throw new ConflictError(`The hall is busy from ${this.describe(clash.startTime)} (show ${clash._id})`);
          }
        }
        // Conditional write: no seat may have been locked or booked since we checked
        const result = await Show.updateOne(
          { _id: show._id, bookedSeats: 0, lockedSeats: 0 },
          { $set: changes },
          { session }
        );
        if (result.matchedCount === 0) {
          throw new ConflictError('Cannot change the time or prices: seats were just locked or booked');
        }
      });
    } finally {
      await session.endSession();
    }

    const updated = await ShowRepository.findById(showId);
    await this.auditUpdate(context, updated, updates);
    return updated;
  }

  /**
   * Cancel a show that hasn't started, then cancel/refund its bookings (onShowCancelled).
   * Idempotent: cancelling an already-cancelled show re-runs the cascade, which only acts
   * on bookings still left, so a partly failed cascade can be finished this way.
   */
  async cancelShow(context, showId, { reason } = {}) {
    const show = await this.loadManagedShow(context, showId);
    if (show.status === 'cancelled') {
      await this.onShowCancelled(show, context);
      return show;
    }
    if (show.status === 'completed' || show.startTime <= new Date()) {
      throw new ConflictError('A show that has started or completed cannot be cancelled');
    }

    const cancelled = await Show.findOneAndUpdate(
      { _id: show._id, status: { $ne: 'cancelled' } },
      {
        $set: {
          status: 'cancelled',
          cancellation: { cancelledAt: new Date(), cancelledBy: context.actor._id, reason },
        },
      },
      { new: true }
    );
    if (!cancelled) return ShowRepository.findById(showId); // cancelled concurrently

    await AuditService.record(context, 'show.cancel', { type: 'Show', id: show._id }, {
      reason,
      bookedSeats: cancelled.bookedSeats,
    });
    await this.onShowCancelled(cancelled, context);
    return cancelled;
  }

  /**
   * Consequences of a cancelled show: every confirmed booking is cancelled with a 100%
   * refund and its customer emailed; pending bookings are expired (a payment that still
   * arrives becomes a late payment, flagged for refund). Idempotent.
   * @param {Show} show
   * @param {Object} context
   * @returns {Promise<{cancelled: number, expired: number}>}
   */
  async onShowCancelled(show, context) {
    const BookingService = require('./BookingService');
    const Booking = require('../models/Booking.model');
    const MailService = require('./MailService');
    const reason = `Show cancelled${show.cancellation && show.cancellation.reason ? `: ${show.cancellation.reason}` : ''}`;

    let cancelled = 0;
    const confirmed = await Booking.find({ show: show._id, status: 'confirmed' });
    for (const booking of confirmed) {
      const result = await BookingService.cancelConfirmedBooking(booking, {
        cancelledBy: context.actor._id,
        reason,
        percent: 100,
      });
      if (result) {
        cancelled += 1;
        MailService.sendBookingCancelled(result, { showCancelled: true }).catch((error) => {
          logger.error({ err: error, bookingId: result._id }, 'failed to send show cancellation email');
        });
      }
    }

    let expired = 0;
    const pending = await Booking.find({ show: show._id, status: 'pending' });
    for (const booking of pending) {
      const result = await BookingService.expireBooking(booking);
      if (result && result.status === 'expired') expired += 1;
    }

    logger.info({ showId: show._id, bookingsCancelled: cancelled, pendingExpired: expired }, 'show cancellation cascade done');
    return { cancelled, expired };
  }

  // =====================================
  // Reads
  // =====================================

  /**
   * Upcoming shows on sale (sold out ones with includeSoldOut), soonest first
   */
  async listShows({ page, limit, movie, cinema, city, date, showType, language, includeSoldOut }) {
    const criteria = {
      startTime: { $gt: new Date() },
      status: { $in: includeSoldOut ? LISTED_STATUSES : Show.BOOKABLE_STATUSES },
    };
    if (movie) criteria.movie = movie;
    if (showType) criteria.showType = showType;
    if (language) criteria.language = language;
    if (date) criteria.date = calendarDateFromString(date);
    if (cinema || city) criteria.cinema = await this.cinemaFilter(cinema, city);

    return ShowRepository.paginate(criteria, {
      page,
      limit,
      sort: { startTime: 1 },
      select: '-seats',
      populate: POPULATE_SUMMARY,
    });
  }

  async getShow(showId) {
    return ShowRepository.findById(showId, { select: '-seats', populate: POPULATE_SUMMARY });
  }

  /**
   * Shows of a movie on a Nepal calendar day (default today), grouped by cinema → hall
   */
  async getShowtimes(idOrSlug, { date, city }) {
    const movie = await MovieRepository.findByIdOrSlug(idOrSlug);
    if (!movie) throw new NotFoundError('Movie not found');

    const day = date || nepalDateString();
    const criteria = {
      movie: movie._id,
      date: calendarDateFromString(day),
      startTime: { $gt: new Date() },
      status: { $in: LISTED_STATUSES },
    };
    if (city) criteria.cinema = await this.cinemaFilter(null, city);

    const shows = await ShowRepository.findAll(criteria, {
      sort: { startTime: 1 },
      select: 'cinema hall startTime endTime showType language subtitles status availableSeats totalSeats basePrice pricing seats.type seats.priceMultiplier',
      populate: [
        { path: 'cinema', select: 'name slug location.city location.address' },
        { path: 'hall', select: 'name hallNumber type' },
      ],
    });

    const cinemas = new Map();
    shows
      .filter((show) => show.cinema && show.hall)
      .forEach((show) => {
        const cinemaKey = show.cinema._id.toString();
        if (!cinemas.has(cinemaKey)) cinemas.set(cinemaKey, { cinema: show.cinema, halls: new Map() });
        const { halls } = cinemas.get(cinemaKey);
        const hallKey = show.hall._id.toString();
        if (!halls.has(hallKey)) halls.set(hallKey, { hall: show.hall, shows: [] });
        halls.get(hallKey).shows.push({
          _id: show._id,
          startTime: show.startTime,
          endTime: show.endTime,
          localTime: nepalTimeString(show.startTime),
          showType: show.showType,
          language: show.language,
          subtitles: show.subtitles,
          status: show.status,
          availableSeats: show.availableSeats,
          totalSeats: show.totalSeats,
          priceFrom: show.seats.length ? Math.min(...show.seats.map((s) => show.priceForSeat(s))) : null,
        });
      });

    return {
      movie: { _id: movie._id, title: movie.title, slug: movie.slug, duration: movie.duration },
      date: day,
      cinemas: [...cinemas.values()]
        .sort((a, b) => a.cinema.name.localeCompare(b.cinema.name))
        .map(({ cinema, halls }) => ({
          cinema,
          halls: [...halls.values()].sort((a, b) => a.hall.hallNumber - b.hall.hallNumber),
        })),
    };
  }

  /**
   * Seat map: rows of `columns` slots (null = no seat), each seat with type, price and
   * status. Expired locks show as available. With a viewer, their own live locks have
   * `mine: true`.
   */
  async getSeatMap(showId, viewer) {
    const show = await ShowRepository.findById(showId);
    const hall = await HallRepository.findOne(
      { _id: show.hall },
      { includeInactive: true, select: 'name hallNumber type seatLayout.aisles seatLayout.columns' }
    );
    const now = new Date();
    const viewerId = viewer ? viewer._id.toString() : null;

    const seats = show.seats.map((seat) => {
      const liveLock = seat.status === 'locked' && seat.lockExpiry > now;
      const status = seat.status === 'booked' ? 'booked' : liveLock ? 'locked' : 'available';
      return {
        seatLabel: seat.seatLabel,
        row: seat.row,
        number: seat.number,
        type: seat.type,
        price: show.priceForSeat(seat),
        status,
        ...(liveLock && viewerId && seat.lockedBy && seat.lockedBy.toString() === viewerId && {
          mine: true,
          lockExpiry: seat.lockExpiry,
        }),
      };
    });

    const positioned = seats.filter((s) => s.row && s.number);
    const rows = [...new Set(positioned.map((s) => s.row))].sort(
      (a, b) => a.length - b.length || a.localeCompare(b)
    );
    const columns = Math.max(
      (hall && hall.seatLayout.columns) || 0,
      ...positioned.map((s) => s.number)
    );
    const count = (status) => seats.filter((s) => s.status === status).length;

    return {
      show: {
        _id: show._id,
        startTime: show.startTime,
        localTime: nepalTimeString(show.startTime),
        date: nepalDateString(show.startTime),
        status: show.status,
        showType: show.showType,
        isOnSale: Show.BOOKABLE_STATUSES.includes(show.status) && show.startTime > now,
      },
      hall: hall ? { _id: hall._id, name: hall.name, hallNumber: hall.hallNumber, type: hall.type } : null,
      rows: rows.length,
      columns,
      aisles: hall ? hall.seatLayout.aisles : [],
      grid: rows.map((row) => ({
        row,
        seats: Array.from({ length: columns }, (_, i) =>
          positioned.find((s) => s.row === row && s.number === i + 1) || null
        ),
      })),
      // Seats without a position (shows created before Milestone 5), listed as-is
      unpositioned: seats.filter((s) => !(s.row && s.number)),
      prices: Object.fromEntries(
        [...new Set(seats.map((s) => s.type))].map((type) => [
          type,
          Math.min(...seats.filter((s) => s.type === type).map((s) => s.price)),
        ])
      ),
      summary: { total: seats.length, available: count('available'), locked: count('locked'), booked: count('booked') },
    };
  }

  // =====================================
  // Helpers
  // =====================================

  ensureCanManage(actor, cinema) {
    if (actor.role === 'admin') return;
    if (
      actor.role === 'cinema_manager' &&
      cinema.manager &&
      cinema.manager.toString() === actor._id.toString()
    ) {
      return;
    }
    throw new ForbiddenError('You do not have permission to manage shows of this cinema.');
  }

  async loadManagedShow(context, showId) {
    const show = await ShowRepository.findById(showId);
    const cinema = await CinemaRepository.findOne({ _id: show.cinema }, { includeInactive: true });
    this.ensureCanManage(context.actor, cinema || {});
    return show;
  }

  /** Cinema filter for a cinema id and/or a city */
  async cinemaFilter(cinemaId, city) {
    if (!city) return cinemaId;
    const inCity = await CinemaRepository.findAll({ 'location.city': city }, { select: '_id' });
    const ids = inCity.map((c) => c._id.toString());
    if (cinemaId) return ids.includes(cinemaId.toString()) ? cinemaId : { $in: [] };
    return { $in: ids };
  }

  async auditUpdate(context, show, updates) {
    await AuditService.record(context, 'show.update', { type: 'Show', id: show._id }, {
      fields: Object.keys(updates),
    });
  }

  /** 'YYYY-MM-DD HH:MM' Nepal time, for messages */
  describe(date) {
    return `${nepalDateString(date)} ${nepalTimeString(date)} NPT`;
  }
}

module.exports = new ShowService();
