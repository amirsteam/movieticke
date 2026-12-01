const mongoose = require('mongoose');
const Payment = require('../models/Payment.model');
const Booking = require('../models/Booking.model');
const Show = require('../models/Show.model');
const Movie = require('../models/Movie.model');
const BookingService = require('./BookingService');
const MailService = require('./MailService');
const logger = require('../utils/logger');
const { getGateway, gatewayFor, gateways } = require('./payments');
const { toPaisa } = require('./payments/PaymentGateway');
const {
  BadRequestError,
  ConflictError,
  NotFoundError,
  ValidationError,
} = require('../utils/errors');

const OPEN = ['initiated', 'pending'];

/**
 * Payments: start a payment for a pending booking, and settle it.
 *
 * Settling ALWAYS asks the gateway (lookup, server-to-server); redirect parameters only
 * identify the payment. Outcomes:
 *   confirmed          payment success, booking confirmed, seats booked (one transaction)
 *   already_processed  the payment had already succeeded; nothing changes (idempotent)
 *   late               paid, but the booking/seats could no longer be confirmed:
 *                      payment success with requiresRefund (refunded in Milestone 9)
 *   amount_mismatch    the gateway reports a different amount: payment failed,
 *                      requiresRefund if money was taken; the booking is untouched
 *   pending            the gateway hasn't finished; try again later
 *   failed / cancelled payment marked, booking expired and its seats released
 *   refunded           the gateway reports a refund
 */
class PaymentService {
  // =====================================
  // Initiate
  // =====================================

  /**
   * Start (or resume) paying for the caller's own pending, unexpired booking
   * @returns {Promise<{payment, redirect: {method, url, fields?}, expiresAt: Date}>}
   */
  async initiate(user, { bookingId, method }, meta = {}) {
    const gateway = getGateway(method);
    if (!gateway) {
      throw new ValidationError('Validation failed', [
        { field: 'method', message: `Payment method ${method} is not available` },
      ]);
    }

    const booking = await Booking.findById(bookingId);
    if (!booking || !booking.user.equals(user._id)) throw new NotFoundError('Booking not found');
    if (booking.status !== 'pending') {
      throw new ConflictError(
        booking.status === 'confirmed' ? 'This booking is already paid' : 'This booking can no longer be paid'
      );
    }
    if (!booking.expiresAt || booking.expiresAt <= new Date()) {
      throw new ConflictError('The payment window has expired; select your seats again');
    }

    let payment = await Payment.findOne({ booking: booking._id, status: { $in: OPEN } });
    if (payment && (payment.paymentMethod !== method || payment.amount !== booking.pricing.total)) {
      payment.status = 'cancelled';
      await payment.save();
      payment = null;
    }
    if (!payment) {
      payment = await Payment.create({
        user: user._id,
        booking: booking._id,
        amount: booking.pricing.total,
        currency: 'NPR',
        paymentMethod: method,
        status: 'initiated',
        gateway: { provider: method },
        metadata: { ip: meta.ip, userAgent: meta.userAgent, deviceType: 'web' },
      });
    }

    const { redirect, refs } = await gateway.initiate(payment, booking);
    payment.set('gateway', { ...(payment.toObject().gateway || {}), ...refs });
    await payment.save();

    return { payment, redirect, expiresAt: booking.expiresAt };
  }

  // =====================================
  // Settle
  // =====================================

  /**
   * Gateway redirect (GET /payments/:method/callback). The query only identifies the
   * payment; a callback with a bad signature is rejected.
   */
  async handleCallback(method, query) {
    const gateway = gateways[method];
    const parsed = gateway.parseCallback(query);
    if (parsed.signatureValid === false) {
      throw new BadRequestError('Invalid payment callback signature');
    }

    let payment = null;
    if (parsed.pidx) payment = await Payment.findOne({ 'gateway.khalti.pidx': parsed.pidx });
    if (!payment && parsed.transactionId) {
      payment = await Payment.findOne({ transactionId: parsed.transactionId, paymentMethod: method });
    }
    if (!payment) throw new NotFoundError('Payment not found');

    return this.settle(payment);
  }

  /**
   * POST /payments/verify: the owner (or an admin) asks to settle a payment.
   * With the mock gateway, `mockStatus` sets the simulated outcome first.
   */
  async verify(user, { transactionId, mockStatus }) {
    const payment = await Payment.findOne({ transactionId });
    if (!payment || !(user.role === 'admin' || payment.user.equals(user._id))) {
      throw new NotFoundError('Payment not found');
    }
    if (payment.paymentMethod === 'mock' && (mockStatus || !gateways.mock.hasOutcome(transactionId))) {
      gateways.mock.setOutcome(transactionId, { status: mockStatus || 'success' });
    }
    return this.settle(payment);
  }

  async settle(payment) {
    if (payment.status === 'success') return this.result(payment._id, 'already_processed');

    const gateway = gatewayFor(payment);
    const lookup = await gateway.lookup(payment);

    switch (lookup.status) {
      case 'success':
        if (toPaisa(lookup.amount) !== toPaisa(payment.amount)) {
          return this.markAmountMismatch(payment, lookup);
        }
        return this.confirm(payment, lookup);
      case 'failed':
      case 'cancelled':
        return this.markFailed(payment, lookup);
      case 'refunded':
        await Payment.updateOne({ _id: payment._id, status: { $in: OPEN } }, { status: 'refunded' });
        return this.result(payment._id, 'refunded');
      default:
        await Payment.updateOne({ _id: payment._id, status: 'initiated' }, { status: 'pending' });
        return this.result(payment._id, 'pending');
    }
  }

  /**
   * Payment success + booking confirmed + seats booked + counters, in one transaction.
   * The conditional payment update makes repeats and races no-ops.
   */
  async confirm(payment, lookup) {
    let outcome = 'already_processed';
    let lateBooking = null;
    const now = new Date();

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        outcome = 'already_processed';
        lateBooking = null;

        const paid = await Payment.findOneAndUpdate(
          { _id: payment._id, status: { $ne: 'success' } },
          {
            $set: {
              status: 'success',
              completedAt: now,
              isVerified: true,
              verifiedAt: now,
              paymentGatewayId: lookup.gatewayTransactionId,
              'gateway.response': lookup.details,
            },
          },
          { new: true, session }
        );
        if (!paid) return;

        const booking = await Booking.findById(paid.booking).session(session);
        let confirmed = false;
        let show = null;
        if (booking && booking.status === 'pending') {
          show = await Show.findById(booking.show).setOptions({ includeInactive: true }).session(session);
          if (show) {
            const result = await show.confirmBooking(
              booking.seats.map((s) => s.seatLabel),
              booking.user,
              booking._id,
              { session, revenue: booking.pricing.subtotal }
            );
            confirmed = result.success;
          }
        }

        if (!confirmed) {
          await Payment.updateOne({ _id: paid._id }, { $set: { requiresRefund: true } }, { session });
          outcome = 'late';
          lateBooking = booking && booking.status === 'pending' ? booking : null;
          return;
        }

        await Booking.updateOne(
          { _id: booking._id },
          { $set: { status: 'confirmed', payment: paid._id, confirmedAt: now }, $unset: { expiresAt: 1 } },
          { session }
        );
        await Movie.updateOne(
          { _id: show.movie },
          { $inc: { totalBookings: 1, popularity: booking.totalSeats * 2 } },
          { session }
        );
        outcome = 'confirmed';
      });
    } finally {
      await session.endSession();
    }

    // Seats were lost (lock expired): drop the stale pending booking too
    if (lateBooking) await BookingService.expireBooking(lateBooking);

    const result = await this.result(payment._id, outcome);
    if (outcome === 'confirmed' && result.booking) {
      MailService.sendBookingConfirmed(result.booking).catch((error) => {
        logger.error({ err: error, bookingId: result.booking._id }, 'failed to send booking confirmation email');
      });
    }
    return result;
  }

  async markAmountMismatch(payment, lookup) {
    await Payment.updateOne(
      { _id: payment._id, status: { $in: OPEN } },
      {
        $set: {
          status: 'failed',
          failedAt: new Date(),
          failureCode: 'AMOUNT_MISMATCH',
          failureReason: `Gateway reported NPR ${lookup.amount}, expected NPR ${payment.amount}`,
          requiresRefund: Boolean(lookup.amount && lookup.amount > 0),
          'gateway.response': lookup.details,
        },
      }
    );
    return this.result(payment._id, 'amount_mismatch');
  }

  async markFailed(payment, lookup) {
    const updated = await Payment.findOneAndUpdate(
      { _id: payment._id, status: { $in: OPEN } },
      {
        $set: {
          status: lookup.status,
          failedAt: new Date(),
          failureReason: `Gateway status: ${lookup.details && lookup.details.status}`,
          'gateway.response': lookup.details,
        },
      },
      { new: true }
    );
    if (updated) {
      const booking = await Booking.findById(updated.booking);
      if (booking && booking.status === 'pending') await BookingService.expireBooking(booking);
    }
    return this.result(payment._id, lookup.status);
  }

  async result(paymentId, outcome) {
    const payment = await Payment.findById(paymentId);
    const booking = payment.booking ? await Booking.findById(payment.booking) : null;
    return { outcome, payment, booking };
  }

  // =====================================
  // Refunds
  // =====================================

  /**
   * Request a refund of `amount` NPR for a paid payment, then try the gateway's refund
   * API. Gateways without one leave the refund `pending` for an admin to process
   * (PATCH /admin/refunds/:paymentId). Idempotent: an existing refund is returned as is.
   * @returns {Promise<Payment>}
   */
  async refund(paymentId, amount, reason) {
    const payment = await Payment.findById(paymentId);
    if (!payment) throw new NotFoundError('Payment not found');
    if (payment.refund && payment.refund.status) return payment;
    if (payment.status !== 'success') {
      throw new ConflictError(`A ${payment.status} payment cannot be refunded`);
    }

    const refundAmount = Math.min(toPaisa(amount), toPaisa(payment.amount)) / 100;
    const requested = await Payment.findOneAndUpdate(
      { _id: payment._id, 'refund.status': { $exists: false } },
      { $set: { refund: { amount: refundAmount, reason, requestedAt: new Date(), status: 'pending' } } },
      { new: true }
    );
    if (!requested) return Payment.findById(payment._id); // requested concurrently

    try {
      const { refundTransactionId } = await gatewayFor(requested).refund(requested, refundAmount);
      return this.completeRefund(requested._id, { reference: refundTransactionId });
    } catch (error) {
      return requested; // manual processing
    }
  }

  /**
   * Mark a refund done (by the gateway, or manually by an admin with a reference).
   * Works for requested refunds and for requiresRefund payments without a request.
   * Updates the payment status, clears requiresRefund, and moves a cancelled booking to
   * refunded.
   * @returns {Promise<Payment>}
   */
  async completeRefund(paymentId, { reference, amount } = {}) {
    const payment = await Payment.findById(paymentId);
    if (!payment) throw new NotFoundError('Payment not found');
    if (payment.refund && payment.refund.status === 'completed') {
      throw new ConflictError('This refund has already been processed');
    }
    if (!(payment.refund && payment.refund.status) && !payment.requiresRefund) {
      throw new ConflictError('No refund is due for this payment');
    }

    const refundAmount = amount !== undefined
      ? Math.min(toPaisa(amount), toPaisa(payment.amount)) / 100
      : (payment.refund && payment.refund.amount) || payment.amount;
    const now = new Date();
    const updated = await Payment.findOneAndUpdate(
      { _id: payment._id, 'refund.status': { $ne: 'completed' } },
      {
        $set: {
          'refund.amount': refundAmount,
          'refund.status': 'completed',
          'refund.processedAt': now,
          'refund.refundTransactionId': reference,
          ...(!(payment.refund && payment.refund.requestedAt) && { 'refund.requestedAt': now }),
          status: toPaisa(refundAmount) >= toPaisa(payment.amount) ? 'refunded' : 'partial_refund',
          requiresRefund: false,
        },
      },
      { new: true }
    );
    if (!updated) throw new ConflictError('This refund has already been processed');

    if (updated.booking) {
      await Booking.updateOne(
        { _id: updated.booking, status: 'cancelled' },
        { $set: { status: 'refunded', 'cancellation.refundStatus': 'processed', 'cancellation.refundAmount': refundAmount } }
      );
    }
    return updated;
  }

  /**
   * Refunds for admins. `pending`: requested but not completed, or flagged
   * requiresRefund (late or mismatched payments); `completed`; `all`.
   */
  async listRefunds({ status, page, limit }) {
    const due = {
      $or: [
        { 'refund.status': { $in: ['pending', 'processing', 'failed'] } },
        { requiresRefund: true, 'refund.status': { $ne: 'completed' } },
      ],
    };
    const done = { 'refund.status': 'completed' };
    const criteria = status === 'pending' ? due : status === 'completed' ? done : { $or: [due, done] };

    const skip = (page - 1) * limit;
    const [data, total] = await Promise.all([
      Payment.find(criteria)
        .sort({ 'refund.requestedAt': -1, updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate({ path: 'booking', select: 'bookingNumber status cancellation showDetails.movieTitle showDetails.showTime' })
        .populate({ path: 'user', select: 'firstName lastName email phone' }),
      Payment.countDocuments(criteria),
    ]);
    const totalPages = Math.ceil(total / limit);
    return {
      data,
      pagination: { page, limit, total, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 },
    };
  }

  // =====================================
  // Reads
  // =====================================

  async listMine(user, { page, limit, status }) {
    const criteria = { user: user._id };
    if (status) criteria.status = status;
    const skip = (page - 1) * limit;
    const [data, total] = await Promise.all([
      Payment.find(criteria).sort({ createdAt: -1 }).skip(skip).limit(limit),
      Payment.countDocuments(criteria),
    ]);
    const totalPages = Math.ceil(total / limit);
    return {
      data,
      pagination: { page, limit, total, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 },
    };
  }

  /** The owner or an admin; anyone else gets 404 */
  async getPayment(viewer, paymentId) {
    const payment = await Payment.findById(paymentId);
    if (!payment || !(viewer.role === 'admin' || payment.user.equals(viewer._id))) {
      throw new NotFoundError('Payment not found');
    }
    return payment;
  }
}

module.exports = new PaymentService();
