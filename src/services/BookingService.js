const mongoose = require('mongoose');
const BookingRepository = require('../repositories/BookingRepository');
const Booking = require('../models/Booking.model');
const ShowRepository = require('../repositories/ShowRepository');
const PricingService = require('./PricingService');
const Show = require('../models/Show.model');
const Movie = require('../models/Movie.model');
const Cinema = require('../models/Cinema.model');
const Hall = require('../models/Hall.model');
const config = require('../config');
const {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} = require('../utils/errors');

const MINUTE = 60 * 1000;
const ACTIVE_STATUSES = ['pending', 'confirmed'];
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

const seatsUnavailable = (labels) =>
  new ConflictError(
    labels.length === 1 ? `Seat ${labels[0]} is not available` : `Seats ${labels.join(', ')} are not available`,
    labels.map((seatLabel) => ({ field: 'seatLabels', seatLabel, message: `Seat ${seatLabel} is not available` }))
  );

/**
 * Seat holds and bookings for customers.
 *
 * Invariant: a pending booking always matches seats its user currently holds (locks).
 * Re-locking the same seats extends both; locking a different selection, or releasing
 * the locks, expires the pending booking first.
 */
class BookingService {
  // =====================================
  // Seat locks
  // =====================================

  /**
   * Hold seats for the user (or extend their hold). All-or-nothing.
   * @returns {Promise<{showId, seats, pricing, rates, currency, lockExpiry, booking: Booking|null}>}
   */
  async lockSeats(user, { showId, seatLabels }) {
    this.ensureSeatCount(seatLabels);
    const show = await this.loadBookableShow(showId);
    const quote = PricingService.quote(show, seatLabels); // also rejects unknown seats

    const pending = await BookingRepository.findPending(user._id, show._id);
    const samePending = pending && sameSet(pending.seats.map((s) => s.seatLabel), seatLabels);
    if (pending && !samePending) {
      await this.expireBooking(pending); // changing the selection drops the old booking
    }

    const result = await show.lockSeats(seatLabels, user._id, config.booking.lockMinutes);
    if (!result.success) {
      throw seatsUnavailable(result.unavailable.length ? result.unavailable : seatLabels);
    }

    // Drop any other seats this user still holds on this show (an abandoned selection)
    const strays = show.seats
      .filter((s) => s.status === 'locked' && s.lockedBy && s.lockedBy.equals(user._id))
      .map((s) => s.seatLabel)
      .filter((label) => !seatLabels.includes(label));
    if (strays.length) await show.releaseSeats(strays, user._id);

    let booking = null;
    if (samePending) {
      booking = await BookingRepository.updateById(pending._id, { expiresAt: result.lockExpiry });
    }

    return {
      showId: show._id,
      ...quote,
      lockExpiry: result.lockExpiry,
      booking,
    };
  }

  /**
   * Release the user's holds on a show (all of them, or `seatLabels`), and expire their
   * pending booking for the show.
   * @returns {Promise<{released: string[], expiredBooking: string|null}>}
   */
  async releaseSeats(user, { showId, seatLabels }) {
    const show = await ShowRepository.findOne({ _id: showId }, { includeInactive: true });
    if (!show) throw new NotFoundError('Show not found');

    const mine = show.seats
      .filter((s) => s.status === 'locked' && s.lockedBy && s.lockedBy.equals(user._id))
      .map((s) => s.seatLabel);
    const labels = seatLabels ? seatLabels.filter((l) => mine.includes(l)) : mine;

    // Expiring the pending booking releases its seats; release whatever else was asked
    const pending = await BookingRepository.findPending(user._id, show._id);
    let expiredBooking = null;
    let viaBooking = [];
    if (pending) {
      await this.expireBooking(pending);
      expiredBooking = pending._id;
      viaBooking = pending.seats.map((s) => s.seatLabel).filter((l) => mine.includes(l));
    }
    const rest = labels.filter((l) => !viaBooking.includes(l));
    const { released } = rest.length ? await show.releaseSeats(rest, user._id) : { released: [] };

    const freed = new Set([...viaBooking, ...released]);
    return { released: mine.filter((l) => freed.has(l)), expiredBooking };
  }

  // =====================================
  // Bookings
  // =====================================

  /**
   * Create a pending booking for seats the user holds. Idempotent: if the user already
   * has a pending booking for these seats, it is returned (created: false).
   * @returns {Promise<{booking: Booking, created: boolean}>}
   */
  async createBooking(user, { showId, seatLabels }, meta = {}) {
    this.ensureSeatCount(seatLabels);
    const show = await this.loadBookableShow(showId);
    const now = new Date();

    const held = seatLabels.map((label) => show.seats.find((s) => s.seatLabel === label));
    const notHeld = seatLabels.filter(
      (label, i) =>
        !held[i] ||
        held[i].status !== 'locked' ||
        !held[i].lockedBy ||
        !held[i].lockedBy.equals(user._id) ||
        held[i].lockExpiry <= now
    );
    if (notHeld.length) {
      throw new ConflictError(
        'Your hold on these seats has expired or they are not locked by you; lock them again',
        notHeld.map((seatLabel) => ({ field: 'seatLabels', seatLabel, message: `Seat ${seatLabel} is not held by you` }))
      );
    }

    const existing = await BookingRepository.findPending(user._id, show._id);
    if (existing) return this.reuseOrConflict(existing, seatLabels);

    const quote = PricingService.quote(show, seatLabels);
    const expiresAt = new Date(Math.min(...held.map((s) => s.lockExpiry.getTime())));

    try {
      const booking = await BookingRepository.create({
        user: user._id,
        show: show._id,
        movie: show.movie,
        cinema: show.cinema,
        seats: quote.seats,
        totalSeats: quote.seats.length,
        pricing: quote.pricing,
        showDetails: await this.snapshotShow(show),
        contactInfo: {
          name: `${user.firstName} ${user.lastName}`,
          email: user.email,
          phone: user.phone,
        },
        status: 'pending',
        expiresAt,
        bookingSource: meta.source || 'web',
        deviceInfo: { ip: meta.ip, userAgent: meta.userAgent },
      });
      return { booking, created: true };
    } catch (error) {
      // A parallel request created it first (unique pending booking per user and show)
      if (error && error.code === 11000) {
        const winner = await BookingRepository.findPending(user._id, show._id);
        if (winner) return this.reuseOrConflict(winner, seatLabels);
      }
      throw error;
    }
  }

  reuseOrConflict(existing, seatLabels) {
    if (sameSet(existing.seats.map((s) => s.seatLabel), seatLabels)) {
      return { booking: existing, created: false };
    }
    throw new ConflictError(
      'You already have a pending booking for this show with other seats; lock the new seats first'
    );
  }

  /**
   * The user's bookings
   * @param {{scope: 'upcoming'|'past'|'all', status?: string, page: number, limit: number}} query
   */
  async listMyBookings(user, { scope, status, page, limit }) {
    const now = new Date();
    const criteria = { user: user._id };
    let sort = { createdAt: -1 };

    if (scope === 'upcoming') {
      criteria['showDetails.showTime'] = { $gt: now };
      criteria.$or = [{ status: 'confirmed' }, { status: 'pending', expiresAt: { $gt: now } }];
      sort = { 'showDetails.showTime': 1 };
    } else if (scope === 'past') {
      criteria.$or = [
        { 'showDetails.showTime': { $lte: now } },
        { status: { $nin: ACTIVE_STATUSES } },
        { status: 'pending', expiresAt: { $lte: now } },
      ];
    }
    if (status) criteria.status = status;

    return BookingRepository.paginate(criteria, { page, limit, sort });
  }

  /**
   * One booking, for its owner, an admin, or the manager of the show's cinema.
   * Anyone else gets 404, so booking ids can't be probed.
   */
  async getBooking(viewer, bookingId) {
    const booking = await BookingRepository.findById(bookingId);
    if (await this.canView(viewer, booking)) return booking;
    throw new NotFoundError('Booking not found');
  }

  async canView(viewer, booking) {
    if (viewer.role === 'admin' || booking.user.equals(viewer._id)) return true;
    if (viewer.role !== 'cinema_manager') return false;
    const show = await Show.findById(booking.show).setOptions({ includeInactive: true }).select('cinema').lean();
    const cinema = show && (await Cinema.findById(show.cinema).setOptions({ includeInactive: true }).select('manager').lean());
    return Boolean(cinema && cinema.manager && cinema.manager.equals(viewer._id));
  }

  /**
   * Expire a pending booking and release its seats. Idempotent (no-op unless pending).
   * Used when the customer changes or drops their selection, and by the expiry job.
   * @param {Booking} booking
   * @returns {Promise<Booking>}
   */
  async expireBooking(booking) {
    const expired = await BookingRepository.transition(booking._id, 'pending', 'expired');
    if (!expired) return BookingRepository.findById(booking._id);

    const show = await Show.findById(expired.show).setOptions({ includeInactive: true });
    if (show) {
      await show.releaseSeats(expired.seats.map((s) => s.seatLabel), expired.user);
    }
    return expired;
  }

  // =====================================
  // Cancellation
  // =====================================

  /**
   * Refund percentage for cancelling `hoursBefore` hours before the show, from
   * config.booking.refundPolicy (largest matching threshold wins; below all → 0).
   */
  refundPercent(hoursBefore) {
    const rule = config.booking.refundPolicy.find((r) => hoursBefore >= r.hours);
    return rule ? rule.percent : 0;
  }

  /**
   * Customer cancels their confirmed booking until CANCELLATION_CUTOFF_HOURS before the
   * show; the refund follows the policy table.
   * @returns {Promise<Booking>}
   */
  async cancelBooking(user, bookingId, { reason } = {}) {
    const booking = await BookingRepository.findById(bookingId).catch(() => null);
    if (!booking || !booking.user.equals(user._id)) throw new NotFoundError('Booking not found');
    if (booking.status !== 'confirmed') {
      throw new ConflictError(`A ${booking.status} booking cannot be cancelled`);
    }

    const hoursBefore = (booking.showDetails.showTime.getTime() - Date.now()) / (60 * MINUTE);
    if (hoursBefore < config.booking.cancellationCutoffHours) {
      throw new ConflictError(
        `Bookings can be cancelled until ${config.booking.cancellationCutoffHours} hours before the show`
      );
    }

    const cancelled = await this.cancelConfirmedBooking(booking, {
      cancelledBy: user._id,
      reason: reason || 'Cancelled by customer',
      percent: this.refundPercent(hoursBefore),
    });
    if (!cancelled) throw new ConflictError('This booking has already been cancelled');
    return cancelled;
  }

  /**
   * Cancel a confirmed booking: in one transaction the booking becomes cancelled (with
   * the refund amount) and its seats are freed; then the refund is requested.
   * Returns null if the booking was no longer confirmed (idempotent for cascades).
   * @param {Booking} booking
   * @param {{cancelledBy: ObjectId, reason: string, percent: number}} options
   * @returns {Promise<Booking|null>}
   */
  async cancelConfirmedBooking(booking, { cancelledBy, reason, percent }) {
    const refundAmount = Math.round((Math.round(booking.pricing.total * 100) * percent) / 100) / 100;
    let cancelled = null;

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        cancelled = await Booking.findOneAndUpdate(
          { _id: booking._id, status: 'confirmed' },
          {
            $set: {
              status: 'cancelled',
              cancellation: {
                cancelledAt: new Date(),
                cancelledBy,
                reason,
                refundAmount,
                ...(refundAmount > 0 && { refundStatus: 'pending' }),
              },
            },
          },
          { new: true, session }
        );
        if (!cancelled) return;

        const show = await Show.findById(booking.show).setOptions({ includeInactive: true }).session(session);
        if (show) {
          await show.releaseBookedSeats(booking._id, { session, revenue: booking.pricing.subtotal });
        }
      });
    } finally {
      await session.endSession();
    }
    if (!cancelled) return null;

    if (refundAmount > 0 && cancelled.payment) {
      const PaymentService = require('./PaymentService'); // lazy: PaymentService requires this module
      await PaymentService.refund(cancelled.payment, refundAmount, reason);
    }
    return BookingRepository.findById(cancelled._id);
  }

  // =====================================
  // Helpers
  // =====================================

  ensureSeatCount(seatLabels) {
    if (seatLabels.length > config.booking.maxSeatsPerBooking) {
      throw new ValidationError('Validation failed', [
        { field: 'seatLabels', message: `At most ${config.booking.maxSeatsPerBooking} seats per booking` },
      ]);
    }
  }

  /** A show that is on sale and starts after the booking cutoff */
  async loadBookableShow(showId) {
    const show = await ShowRepository.findOne({ _id: showId });
    if (!show) throw new NotFoundError('Show not found');
    if (!Show.BOOKABLE_STATUSES.includes(show.status)) {
      throw new ConflictError(
        show.status === 'sold_out' ? 'This show is sold out' : 'This show is not open for booking'
      );
    }
    const cutoff = new Date(show.startTime.getTime() - config.booking.cutoffMinutes * MINUTE);
    if (new Date() >= cutoff) {
      throw new ConflictError(
        `Online booking closes ${config.booking.cutoffMinutes} minutes before the show`
      );
    }
    return show;
  }

  /** Denormalized show data, so the booking stays a fixed receipt */
  async snapshotShow(show) {
    const [movie, cinema, hall] = await Promise.all([
      Movie.findById(show.movie).setOptions({ includeInactive: true }).lean(),
      Cinema.findById(show.cinema).setOptions({ includeInactive: true }).lean(),
      Hall.findById(show.hall).setOptions({ includeInactive: true }).select('name hallNumber').lean(),
    ]);
    if (!movie || !cinema || !hall) {
      throw new BadRequestError('The show references a missing movie, cinema or hall');
    }
    return {
      movieTitle: movie.title,
      movieTitleNepali: movie.titleNepali,
      moviePoster: movie.poster,
      cinemaName: cinema.name,
      cinemaAddress: [cinema.location.address, cinema.location.city].filter(Boolean).join(', '),
      hallName: hall.name,
      showDate: show.date,
      showTime: show.startTime,
      showType: show.showType,
      language: show.language,
      duration: movie.duration,
    };
  }
}

module.exports = new BookingService();
