const mongoose = require('mongoose');
const Booking = require('../models/Booking.model');
const Payment = require('../models/Payment.model');
const Show = require('../models/Show.model');
const Cinema = require('../models/Cinema.model');
const UserRepository = require('../repositories/UserRepository');
const { NEPAL_TZ, nepalDateString, nepalDayRange, nepalTimeString } = require('../utils/time');
const { NotFoundError, ValidationError } = require('../utils/errors');

const DAY = 24 * 60 * 60 * 1000;
const MAX_REPORT_DAYS = 366;
const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Sum of an NPR amount in paisa (exact), e.g. paisa('$pricing.total') */
const paisa = (path) => ({ $round: [{ $multiply: [{ $ifNull: [path, 0] }, 100] }, 0] });
const refundedPaisa = {
  $cond: [{ $eq: ['$cancellation.refundStatus', 'processed'] }, paisa('$cancellation.refundAmount'), 0],
};
const salesGroup = (id, extra = {}) => ({
  $group: {
    _id: id,
    bookings: { $sum: 1 },
    tickets: { $sum: '$totalSeats' },
    grossPaisa: { $sum: paisa('$pricing.total') },
    refundedPaisa: { $sum: refundedPaisa },
    ...extra,
  },
});
const toAmounts = ({ grossPaisa = 0, refundedPaisa: refunded = 0, ...rest }) => ({
  ...rest,
  gross: grossPaisa / 100,
  refunded: refunded / 100,
  net: (grossPaisa - refunded) / 100,
});
const emptySales = () => ({ bookings: 0, tickets: 0, gross: 0, refunded: 0, net: 0 });

/**
 * Reports for admins (everything) and cinema managers (their cinemas only).
 *
 * Sales are bookings counted by when payment confirmed them (Booking.confirmedAt), so a
 * later cancellation stays in the period of the sale. gross = amount paid; refunded =
 * refunds processed for those bookings; net = gross − refunded. Amounts are summed in
 * paisa, so totals are exact. Days are Nepal calendar days (Asia/Kathmandu).
 */
class ReportService {
  // =====================================
  // Dashboards
  // =====================================

  /** Admin dashboard: everything */
  async adminDashboard() {
    const [users, sales, topMovies, occupancy, pendingRefunds] = await Promise.all([
      UserRepository.getStatistics(),
      this.salesWindows(),
      this.topMovies(),
      this.occupancy(),
      Payment.countDocuments({
        $or: [
          { 'refund.status': { $in: ['pending', 'processing', 'failed'] } },
          { requiresRefund: true, 'refund.status': { $ne: 'completed' } },
        ],
      }),
    ]);
    return { users, sales, topMovies, occupancy, pendingRefunds };
  }

  /** Manager dashboard: the same numbers for the manager's cinemas only */
  async managerDashboard(manager) {
    const cinemas = await this.managedCinemas(manager);
    const ids = cinemas.map((c) => c._id);
    const [sales, topMovies, occupancy, upcomingShows] = await Promise.all([
      this.salesWindows(ids),
      this.topMovies(ids),
      this.occupancy(ids),
      Show.countDocuments({
        cinema: { $in: ids },
        startTime: { $gt: new Date() },
        status: { $nin: ['cancelled', 'completed'] },
      }),
    ]);
    return { cinemas, sales, topMovies, occupancy, upcomingShows };
  }

  /** Bookings, tickets and money for today, the last 7 and the last 30 Nepal days */
  async salesWindows(cinemaIds) {
    const today = nepalDateString();
    const since = (days) => nepalDayRange(nepalDateString(new Date(Date.now() - (days - 1) * DAY))).start;
    const windows = { today: nepalDayRange(today).start, last7Days: since(7), last30Days: since(30) };

    const [result] = await Booking.aggregate([
      { $match: { confirmedAt: { $gte: windows.last30Days }, ...this.scope(cinemaIds) } },
      {
        $facet: Object.fromEntries(
          Object.entries(windows).map(([name, from]) => [
            name,
            [{ $match: { confirmedAt: { $gte: from } } }, salesGroup(null)],
          ])
        ),
      },
    ]);
    return Object.fromEntries(
      Object.keys(windows).map((name) => {
        const [row] = result[name];
        return [name, row ? toAmounts({ ...row, _id: undefined }) : emptySales()];
      })
    );
  }

  /** Top movies by tickets sold in the last 30 days */
  async topMovies(cinemaIds, limit = 5) {
    const rows = await Booking.aggregate([
      { $match: { confirmedAt: { $gte: new Date(Date.now() - 30 * DAY) }, ...this.scope(cinemaIds) } },
      salesGroup('$movie', { title: { $first: '$showDetails.movieTitle' } }),
      { $sort: { tickets: -1, grossPaisa: -1 } },
      { $limit: limit },
    ]);
    return rows.map(({ _id, ...row }) => ({ movie: _id, ...toAmounts(row) }));
  }

  /** Average occupancy (booked / total seats) of shows completed in the last 30 days */
  async occupancy(cinemaIds) {
    const [row] = await Show.aggregate([
      {
        $match: {
          status: 'completed',
          startTime: { $gte: new Date(Date.now() - 30 * DAY) },
          totalSeats: { $gt: 0 },
          ...this.scope(cinemaIds),
        },
      },
      {
        $group: {
          _id: null,
          shows: { $sum: 1 },
          average: { $avg: { $divide: ['$bookedSeats', '$totalSeats'] } },
        },
      },
    ]);
    return row
      ? { completedShows: row.shows, averagePercent: Math.round(row.average * 1000) / 10 }
      : { completedShows: 0, averagePercent: 0 };
  }

  // =====================================
  // Sales report
  // =====================================

  /**
   * Sales between two Nepal dates (inclusive), grouped by day, movie or cinema
   * @returns {Promise<{from, to, groupBy, rows: Object[], totals: Object}>}
   */
  async sales({ from, to, groupBy }, cinemaIds) {
    const start = nepalDayRange(from).start;
    const end = nepalDayRange(to).end;
    if (start >= end) {
      throw new ValidationError('Validation failed', [{ field: 'to', message: 'to must not be before from' }]);
    }
    if ((end - start) / DAY > MAX_REPORT_DAYS) {
      throw new ValidationError('Validation failed', [
        { field: 'to', message: `A report covers at most ${MAX_REPORT_DAYS} days` },
      ]);
    }

    const groups = {
      day: { id: { $dateToString: { format: '%Y-%m-%d', date: '$confirmedAt', timezone: NEPAL_TZ } }, sort: { _id: 1 } },
      movie: { id: '$movie', extra: { label: { $first: '$showDetails.movieTitle' } }, sort: { grossPaisa: -1, _id: 1 } },
      cinema: { id: '$cinema', extra: { label: { $first: '$showDetails.cinemaName' } }, sort: { grossPaisa: -1, _id: 1 } },
    };
    const group = groups[groupBy];

    const rows = await Booking.aggregate([
      { $match: { confirmedAt: { $gte: start, $lt: end }, ...this.scope(cinemaIds) } },
      salesGroup(group.id, group.extra),
      { $sort: group.sort },
    ]);

    const shaped = rows.map(({ _id, label, ...row }) => ({
      ...(groupBy === 'day' ? { date: _id } : { [groupBy]: _id, name: label }),
      ...toAmounts(row),
    }));
    const totals = toAmounts(
      rows.reduce(
        (sum, r) => ({
          bookings: sum.bookings + r.bookings,
          tickets: sum.tickets + r.tickets,
          grossPaisa: sum.grossPaisa + r.grossPaisa,
          refundedPaisa: sum.refundedPaisa + r.refundedPaisa,
        }),
        { bookings: 0, tickets: 0, grossPaisa: 0, refundedPaisa: 0 }
      )
    );
    return { from, to, groupBy, timezone: NEPAL_TZ, currency: 'NPR', rows: shaped, totals };
  }

  /** Column definitions for CSV export of a sales report */
  salesColumns(groupBy) {
    const first = groupBy === 'day'
      ? [{ key: 'date', header: 'date' }]
      : [{ key: groupBy, header: `${groupBy}_id` }, { key: 'name', header: groupBy }];
    return [
      ...first,
      { key: 'bookings', header: 'bookings' },
      { key: 'tickets', header: 'tickets' },
      { key: 'gross', header: 'gross_npr' },
      { key: 'refunded', header: 'refunded_npr' },
      { key: 'net', header: 'net_npr' },
    ];
  }

  // =====================================
  // Manager: attendees of a show
  // =====================================

  /**
   * Paid bookings of a show, for the door: who, which seats, checked in or not.
   * Admins see any show; managers only their cinemas' (others 404).
   */
  async showAttendees(viewer, showId) {
    const show = await Show.findById(showId).setOptions({ includeInactive: true })
      .select('startTime cinema movie hall status totalSeats bookedSeats')
      .populate({ path: 'movie', select: 'title', options: { includeInactive: true } })
      .lean();
    if (!show) throw new NotFoundError('Show not found');
    if (viewer.role !== 'admin') {
      const mine = await this.managedCinemas(viewer);
      if (!mine.some((c) => c._id.equals(show.cinema))) throw new NotFoundError('Show not found');
    }

    const bookings = await Booking.find({ show: show._id, status: { $in: ['confirmed', 'completed', 'no_show'] } })
      .sort({ bookingNumber: 1 })
      .lean();
    const attendees = bookings.map((b) => ({
      bookingNumber: b.bookingNumber,
      name: b.contactInfo && b.contactInfo.name,
      phone: b.contactInfo && b.contactInfo.phone,
      seats: b.seats.map((s) => s.seatLabel),
      status: b.status,
      checkedIn: Boolean(b.checkedIn),
      checkedInAt: b.checkedInAt,
    }));

    return {
      show: {
        _id: show._id,
        movieTitle: show.movie && show.movie.title,
        startTime: show.startTime,
        localTime: nepalTimeString(show.startTime),
        date: nepalDateString(show.startTime),
        status: show.status,
      },
      summary: {
        bookings: attendees.length,
        tickets: attendees.reduce((n, a) => n + a.seats.length, 0),
        checkedIn: attendees.filter((a) => a.checkedIn).length,
      },
      attendees,
    };
  }

  // =====================================
  // Admin lookup
  // =====================================

  /**
   * Find bookings and payments by booking number, transaction id, gateway id, or the
   * customer's phone or email. The query is matched literally.
   */
  async lookup(q) {
    const text = q.trim();
    const prefix = new RegExp(`^${escapeRegex(text)}`, 'i');
    const users = await UserRepository.findAll(
      { $or: [{ email: text.toLowerCase() }, { phone: text }] },
      { includeInactive: true, select: '_id' }
    );
    const userIds = users.map((u) => u._id);

    const [bookings, payments] = await Promise.all([
      Booking.find({
        $or: [
          { bookingNumber: prefix },
          { 'contactInfo.email': text.toLowerCase() },
          { 'contactInfo.phone': text },
          ...(userIds.length ? [{ user: { $in: userIds } }] : []),
        ],
      }).sort({ createdAt: -1 }).limit(20),
      Payment.find({
        $or: [
          { transactionId: prefix },
          { paymentGatewayId: text },
          ...(userIds.length ? [{ user: { $in: userIds } }] : []),
        ],
      }).sort({ createdAt: -1 }).limit(20),
    ]);
    return { bookings, payments };
  }

  // =====================================
  // Helpers
  // =====================================

  /** Cinemas (any status) managed by this user */
  async managedCinemas(user) {
    return Cinema.find({ manager: user._id })
      .setOptions({ includeInactive: true })
      .select('name slug location.city isActive')
      .lean();
  }

  /** $match fragment restricting to cinemas (undefined = all) */
  scope(cinemaIds) {
    return cinemaIds ? { cinema: { $in: cinemaIds.map((id) => new mongoose.Types.ObjectId(String(id))) } } : {};
  }

  /** Manager-scoped sales report */
  async managerSales(manager, query) {
    const cinemas = await this.managedCinemas(manager);
    return this.sales(query, cinemas.map((c) => c._id));
  }
}

module.exports = new ReportService();
