const jwt = require('jsonwebtoken');
const QRCode = require('qrcode');
const Booking = require('../models/Booking.model');
const Show = require('../models/Show.model');
const Cinema = require('../models/Cinema.model');
const AuditService = require('./AuditService');
const config = require('../config');
const { nepalDateString, nepalTimeString } = require('../utils/time');
const {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} = require('../utils/errors');

const MINUTE = 60 * 1000;
const TOKEN_TYPE = 'ticket';

/**
 * Tickets and check-in.
 *
 * The QR code encodes a JWT signed with TICKET_SECRET (not the auth secrets) holding only
 * { typ: 'ticket', b: bookingId, s: showId } and expiring when check-in closes, so it
 * carries no personal data and can't be forged or edited.
 */
class TicketService {
  /**
   * Ticket for the owner's confirmed booking: details, the signed token and its QR code
   * (PNG data URL)
   */
  async getTicket(user, bookingId) {
    const booking = await Booking.findById(bookingId);
    if (!booking || !booking.user.equals(user._id)) throw new NotFoundError('Booking not found');
    if (booking.status !== 'confirmed') {
      throw new ConflictError(`A ${booking.status} booking has no valid ticket`);
    }

    const show = await Show.findById(booking.show).setOptions({ includeInactive: true }).select('startTime').lean();
    const closesAt = new Date(show.startTime.getTime() + config.tickets.checkInClosesMinutesAfter * MINUTE);
    if (closesAt <= new Date()) throw new ConflictError('This show has already started; the ticket has expired');

    const token = jwt.sign(
      { typ: TOKEN_TYPE, b: booking._id.toString(), s: booking.show.toString(), exp: Math.floor(closesAt / 1000) },
      config.tickets.secret,
      { algorithm: 'HS256' }
    );
    const qrCode = await QRCode.toDataURL(token, { errorCorrectionLevel: 'M', margin: 1, width: 320 });
    const d = booking.showDetails;

    return {
      ticket: {
        bookingId: booking._id,
        bookingNumber: booking.bookingNumber,
        status: booking.status,
        movieTitle: d.movieTitle,
        movieTitleNepali: d.movieTitleNepali,
        cinemaName: d.cinemaName,
        cinemaAddress: d.cinemaAddress,
        hallName: d.hallName,
        showTime: d.showTime,
        date: nepalDateString(d.showTime),
        localTime: nepalTimeString(d.showTime),
        showType: d.showType,
        language: d.language,
        seats: booking.seats.map((s) => ({ seatLabel: s.seatLabel, type: s.type })),
        totalSeats: booking.totalSeats,
        total: booking.pricing.total,
        checkedIn: booking.checkedIn,
      },
      token,
      qrCode,
      validUntil: closesAt,
    };
  }

  /**
   * Check a ticket in at the cinema (admin, or the manager of the booking's cinema).
   * Rejects forged, edited or expired tokens (400), other cinemas (403), bookings that
   * aren't confirmed or are outside the check-in window (409), and second scans (409).
   */
  async checkIn(context, token) {
    let claims;
    try {
      claims = jwt.verify(token, config.tickets.secret, { algorithms: ['HS256'] });
    } catch (error) {
      throw new BadRequestError(error.name === 'TokenExpiredError' ? 'This ticket has expired' : 'Invalid ticket');
    }
    if (claims.typ !== TOKEN_TYPE || !claims.b || !claims.s) throw new BadRequestError('Invalid ticket');

    const booking = await Booking.findById(claims.b).catch(() => null);
    if (!booking || booking.show.toString() !== claims.s) throw new NotFoundError('Booking not found');

    const show = await Show.findById(booking.show).setOptions({ includeInactive: true }).select('startTime cinema').lean();
    const cinema = await Cinema.findById(show.cinema).setOptions({ includeInactive: true }).select('manager').lean();
    const { actor } = context;
    if (actor.role !== 'admin' && !(cinema && cinema.manager && cinema.manager.equals(actor._id))) {
      throw new ForbiddenError('This ticket is for another cinema');
    }

    if (booking.status !== 'confirmed') {
      if (booking.checkedIn) throw this.alreadyCheckedIn(booking);
      throw new ConflictError(`This booking is ${booking.status}`);
    }
    const now = new Date();
    const opens = new Date(show.startTime.getTime() - config.tickets.checkInOpensMinutesBefore * MINUTE);
    const closes = new Date(show.startTime.getTime() + config.tickets.checkInClosesMinutesAfter * MINUTE);
    if (now < opens) throw new ConflictError(`Check-in opens at ${nepalTimeString(opens)} (${nepalDateString(opens)})`);
    if (now > closes) throw new ConflictError('Check-in for this show has closed');

    const checkedIn = await Booking.findOneAndUpdate(
      { _id: booking._id, status: 'confirmed', checkedIn: { $ne: true } },
      { $set: { checkedIn: true, checkedInAt: now } },
      { new: true }
    );
    if (!checkedIn) throw this.alreadyCheckedIn(await Booking.findById(booking._id));

    await AuditService.record(context, 'booking.check_in', { type: 'Booking', id: booking._id }, {
      seats: booking.seats.map((s) => s.seatLabel),
    });
    return {
      bookingNumber: checkedIn.bookingNumber,
      name: checkedIn.contactInfo && checkedIn.contactInfo.name,
      movieTitle: checkedIn.showDetails.movieTitle,
      hallName: checkedIn.showDetails.hallName,
      localTime: nepalTimeString(checkedIn.showDetails.showTime),
      seats: checkedIn.seats.map((s) => s.seatLabel),
      checkedInAt: checkedIn.checkedInAt,
    };
  }

  alreadyCheckedIn(booking) {
    const at = booking && booking.checkedInAt ? ` at ${nepalTimeString(booking.checkedInAt)}` : '';
    return new ConflictError(`This ticket was already checked in${at}`);
  }
}

module.exports = new TicketService();
