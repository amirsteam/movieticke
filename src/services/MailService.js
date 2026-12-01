const config = require('../config');
const logger = require('../utils/logger');

/**
 * Outgoing email.
 *
 * Transport is chosen by config.mail.transport:
 * - 'console' (default): prints the message. Under NODE_ENV=test it prints nothing and
 *   appends to `outbox` instead, so tests can read links from sent mail.
 * - 'smtp': nodemailer with config.mail.smtp.
 *
 * Message: { to, subject, text, html? }
 */
class MailService {
  constructor() {
    this.outbox = [];
    this.transporter = null;
  }

  /**
   * @param {{to: string, subject: string, text: string, html?: string}} message
   * @returns {Promise<void>}
   */
  async send(message) {
    const mail = { from: config.mail.from, ...message };

    if (config.mail.transport === 'smtp') {
      await this.getSmtpTransporter().sendMail(mail);
      return;
    }

    if (config.env === 'test') {
      this.outbox.push(mail);
      return;
    }

    // The body (with its one-time links) is only logged in development
    if (config.env === 'development') {
      logger.info({ mail: { to: mail.to, subject: mail.subject }, body: mail.text }, 'email (console transport)');
    } else {
      logger.warn({ mail: { to: mail.to, subject: mail.subject } }, 'email not sent: MAIL_TRANSPORT=console');
    }
  }

  getSmtpTransporter() {
    if (!this.transporter) {
      const nodemailer = require('nodemailer');
      const { host, port, secure, user, pass } = config.mail.smtp;
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        ...(user ? { auth: { user, pass } } : {}),
      });
    }
    return this.transporter;
  }

  /** Test helper: messages sent under NODE_ENV=test with the console transport. */
  clearOutbox() {
    this.outbox = [];
  }

  // =====================================
  // Templates
  // =====================================

  async sendEmailVerification(user, token) {
    const link = `${config.clientUrl}/verify-email/${token}`;
    await this.send({
      to: user.email,
      subject: 'Verify your email address',
      text:
        `Namaste ${user.firstName},\n\n` +
        `Please verify your email address by opening this link:\n${link}\n\n` +
        `The link expires in ${config.auth.emailVerificationTtlHours} hours.`,
    });
  }

  /** Booking confirmed after payment, with the ticket link */
  async sendBookingConfirmed(booking) {
    const { nepalDateString, nepalTimeString } = require('../utils/time');
    const d = booking.showDetails || {};
    await this.send({
      to: booking.contactInfo.email,
      subject: `Your tickets: ${d.movieTitle} (${booking.bookingNumber})`,
      text:
        `Namaste ${booking.contactInfo.name},\n\n` +
        `Your booking ${booking.bookingNumber} is confirmed.\n\n` +
        `${d.movieTitle}\n${d.cinemaName}, ${d.hallName}\n` +
        `${d.showTime ? `${nepalDateString(d.showTime)} at ${nepalTimeString(d.showTime)} (Nepal time)` : ''}\n` +
        `Seats: ${booking.seats.map((s) => s.seatLabel).join(', ')}\n` +
        `Total paid: NPR ${booking.pricing.total}\n\n` +
        `Show the QR code from your ticket at the entrance: ${config.clientUrl}/bookings/${booking._id}/ticket`,
    });
  }

  /** Booking cancelled (by the customer or because the show was cancelled) */
  async sendBookingCancelled(booking, { showCancelled = false } = {}) {
    const d = booking.showDetails || {};
    const refund = booking.cancellation && booking.cancellation.refundAmount;
    await this.send({
      to: booking.contactInfo.email,
      subject: showCancelled
        ? `Show cancelled: ${d.movieTitle} (${booking.bookingNumber})`
        : `Booking cancelled: ${booking.bookingNumber}`,
      text:
        `Namaste ${booking.contactInfo.name},\n\n` +
        (showCancelled
          ? `We're sorry: the ${d.movieTitle} show at ${d.cinemaName} has been cancelled, so your booking ${booking.bookingNumber} is cancelled.\n`
          : `Your booking ${booking.bookingNumber} for ${d.movieTitle} has been cancelled.\n`) +
        (refund > 0
          ? `A refund of NPR ${refund} is on its way to your original payment method.\n`
          : 'No refund applies to this cancellation.\n'),
    });
  }

  async sendPasswordReset(user, token) {
    const link = `${config.clientUrl}/reset-password/${token}`;
    await this.send({
      to: user.email,
      subject: 'Reset your password',
      text:
        `Namaste ${user.firstName},\n\n` +
        `Someone asked to reset your password. If it was you, open this link:\n${link}\n\n` +
        `The link expires in ${config.auth.passwordResetTtlMinutes} minutes. ` +
        'If you did not ask for this, you can ignore this email.',
    });
  }
}

module.exports = new MailService();
